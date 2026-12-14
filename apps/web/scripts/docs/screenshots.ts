/**
 * Takes the web screenshots in docs/images/web/ from the instance scripts/docs/seed.ts built.
 *
 *   WALLABY_DOCS_URL=http://127.0.0.1:10050 WALLABY_DOCS_PASSWORD=… WALLABY_DOCS_TOKEN=wb_… \
 *     npx tsx scripts/docs/screenshots.ts [name ...]
 *
 * Each shot is one function below; pass names to retake only those.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { chromium, type Page } from "@playwright/test";

const base = (process.env.WALLABY_DOCS_URL ?? "http://127.0.0.1:10050").replace(/\/$/, "");
const password = process.env.WALLABY_DOCS_PASSWORD ?? "";
const token = process.env.WALLABY_DOCS_TOKEN ?? "";
const output = path.resolve(import.meta.dirname, "../../../../docs/images/web");
const only = process.argv.slice(2);

async function api(method: string, route: string, body?: unknown) {
  const response = await fetch(`${base}/api${route}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status}`);
  return response.status === 204 ? null : response.json();
}

async function entryId(title: string): Promise<string> {
  const { items } = await api("GET", "/entries?view=all&perPage=50") as { items: { id: string; title: string }[] };
  return items.find((item) => item.title === title)!.id;
}

async function signIn(page: Page) {
  await page.goto(`${base}/auth/signin`);
  await page.getByLabel(/username/i).fill("reader");
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/entries/);
}

async function shot(page: Page, name: string, options: { fullPage?: boolean } = {}) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: options.fullPage ?? false });
  console.info(`docs/images/web/${name}.png`);
}

type Shot = (page: Page) => Promise<void>;
const shots: Record<string, Shot> = {
  "sign-in": async (page) => { await page.context().clearCookies(); await page.goto(`${base}/auth/signin`); await shot(page, "sign-in"); await signIn(page); },
  library: async (page) => { await page.goto(`${base}/entries`); await shot(page, "library"); },
  "library-grid": async (page) => {
    await page.goto(`${base}/entries`);
    await page.getByRole("button", { name: /grid/i }).first().click();
    await shot(page, "library-grid");
    await page.getByRole("button", { name: /list/i }).first().click();
  },
  save: async (page) => { await page.goto(`${base}/entries/new`); await shot(page, "save"); },
  reader: async (page) => { await page.goto(`${base}/entries/${await entryId("Why phone batteries wear out")}`); await shot(page, "reader"); },
  studio: async (page) => {
    await page.goto(`${base}/entries/${await entryId("Why phone batteries wear out")}`);
    await page.getByRole("tab", { name: /assistant|studio/i }).first().click();
    await page.getByText(/Key points|Summary/).first().waitFor({ timeout: 30_000 });
    await shot(page, "studio");
  },
  translation: async (page) => {
    await api("PATCH", "/preferences", { translationLanguage: "zh-CN" });
    await page.goto(`${base}/entries/${await entryId("Why phone batteries wear out")}`);
    const toggle = page.getByRole("button", { name: /Parallel/ });
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    const resumed = page.getByText("Picked up where you left off");
    if (await resumed.isVisible().catch(() => false)) await resumed.locator("..").getByRole("button").last().click();
    await page.waitForTimeout(800);
    await shot(page, "translation");
    await toggle.click();
  },
  listening: async (page) => {
    await page.goto(`${base}/entries/${await entryId("What a good night's sleep actually does")}`);
    await page.getByRole("button", { name: /Listen|Read aloud/ }).first().click();
    // Headless Chromium has no system voices; the natural voice runs in the page.
    await page.getByRole("radio", { name: /Natural voice/ }).click();
    if (await page.getByRole("button", { name: "Play", exact: true }).isVisible()) await page.getByRole("button", { name: "Play", exact: true }).click();
    await page.getByText(/Paragraph [2-5] of 5/).waitFor({ timeout: 90_000 }).catch(() => undefined);
    await shot(page, "listening");
    await page.getByRole("button", { name: "Stop listening" }).click().catch(() => undefined);
  },
  queue: async (page) => { await page.goto(`${base}/entries/queue`); await shot(page, "queue"); },
  "ask-library": async (page) => {
    await page.goto(`${base}/entries/ask`);
    await page.getByLabel("Your question").fill("What do my articles say about heat?");
    await page.getByRole("button", { name: "Ask" }).click();
    await page.getByText(/\[\d\]/).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1_500);
    await shot(page, "ask-library");
  },
  tags: async (page) => { await page.goto(`${base}/entries/tags`); await shot(page, "tags"); },
  "import-export": async (page) => { await page.goto(`${base}/entries/import`); await shot(page, "import-export"); },
  settings: async (page) => { await page.goto(`${base}/entries/settings`); await shot(page, "settings"); },
  "connect-phone": async (page) => {
    await page.goto(`${base}/entries/settings`);
    const section = page.locator("section", { has: page.getByRole("heading", { name: "API access" }) });
    await section.getByLabel("Token name").fill("Phone");
    await section.getByRole("button", { name: "Create token" }).click();
    await section.locator("img.token-qr, .token-qr img").first().waitFor();
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await section.screenshot({ path: path.join(output, "connect-phone.png") });
    console.info("docs/images/web/connect-phone.png");
  },
  plans: async (page) => { await page.goto(`${base}/entries/plans`); await shot(page, "plans"); },
};

const mobileShots: Record<string, Shot> = {
  "mobile-library": async (page) => { await page.goto(`${base}/entries`); await shot(page, "mobile-library"); },
  "mobile-reader": async (page) => { await page.goto(`${base}/entries/${await entryId("城市里的茶馆")}`); await shot(page, "mobile-reader"); },
};

const darkShots: Record<string, Shot> = {
  "reader-dark": async (page) => { await page.goto(`${base}/entries/${await entryId("A short history of Port Ellis harbor")}`); await shot(page, "reader-dark"); },
};

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [settings, set] of [
    [{ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }, shots],
    [{ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, mobileShots],
    [{ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, colorScheme: "dark" as const }, darkShots],
  ] as const) {
    const names = Object.keys(set).filter((name) => !only.length || only.includes(name));
    if (!names.length) continue;
    const context = await browser.newContext({ ...settings, locale: "en-US" });
    const page = await context.newPage();
    await signIn(page);
    for (const name of names) {
      try { await set[name](page); } catch (error) { console.error(`${name}: ${error instanceof Error ? error.message.split("\n")[0] : error}`); }
    }
    await context.close();
  }
} finally {
  await browser.close();
}
