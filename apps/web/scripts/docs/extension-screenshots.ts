/**
 * Takes the browser companion's screenshots in docs/images/extension/ against the instance
 * scripts/docs/seed.ts built (the `reader` phase is enough). Run `npm run extension:build` first.
 *
 *   WALLABY_DOCS_URL=http://127.0.0.1:10050 WALLABY_DOCS_TOKEN=wb_… npx tsx scripts/docs/extension-screenshots.ts
 *
 * Like the companion's own tests, it loads a copy of the Chrome build with the instance's host
 * pregranted (Playwright can't answer the permission prompt) and opens the popup in a tab.
 */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium, type Page } from "@playwright/test";

const base = (process.env.WALLABY_DOCS_URL ?? "http://127.0.0.1:10050").replace(/\/$/, "");
const token = process.env.WALLABY_DOCS_TOKEN ?? "";
if (!token) throw new Error("Set WALLABY_DOCS_TOKEN");
const build = path.resolve(import.meta.dirname, "../../../extension/dist/chrome");
const output = path.resolve(import.meta.dirname, "../../../../docs/images/extension");

const article = {
  url: "https://journal.example.test/slow-mornings",
  title: "The case for slow mornings",
  paragraphs: [
    "A slow morning is not a lazy one. It is an hour, or even twenty minutes, in which nothing is urgent yet: the kettle, a window, a page of something you chose.",
    "People who keep such a habit often describe the rest of the day as easier to steer. The reason is less mystical than it sounds. Decisions made before the inbox opens are your own decisions.",
    "You do not need to wake earlier to have one. Move the phone out of the bedroom, leave the news until after breakfast, and keep one book within reach of the chair you sit in.",
  ],
};

async function main() {
  await mkdir(output, { recursive: true });
  const work = await mkdtemp(path.join(tmpdir(), "wallaby-extension-docs-"));
  const extension = path.join(work, "extension");
  await cp(build, extension, { recursive: true });
  const manifestPath = path.join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.host_permissions = [`${new URL(base).protocol}//${new URL(base).hostname}/*`]; // Host permissions ignore the port.
  await writeFile(manifestPath, JSON.stringify(manifest));

  const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--enable-unsafe-extension-debugging"],
  });
  try {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent("serviceworker");
    const root = `chrome-extension://${new URL(worker.url()).hostname}`;

    // Settings, connected.
    const options = await context.newPage();
    await options.setViewportSize({ width: 900, height: 760 });
    await options.goto(`${root}/options.html`);
    await options.getByLabel("Your Wallaby instance").fill(base);
    await options.getByLabel("API token", { exact: true }).fill(token);
    await options.getByRole("button", { name: "Connect your library" }).click();
    await options.locator("#account").filter({ hasText: "Connected to" }).waitFor().catch(async (error) => {
      console.error(await options.locator("body").innerText());
      throw error;
    });
    await options.screenshot({ path: path.join(output, "options.png"), fullPage: true });

    // An article page, and the popup the toolbar button opens on it.
    const page = await context.newPage();
    await page.route(article.url, (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><title>${article.title}</title></head><body><main><article><h1>${article.title}</h1>${article.paragraphs.map((p) => `<p>${p}</p>`).join("")}</article></main></body></html>`,
    }));
    await page.goto(article.url);
    // Press the toolbar button, which grants the extension this tab (activeTab) so it can capture it.
    const extensionId = new URL(root).hostname;
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }] });
    const target = targetInfos.find((candidate) => candidate.url === page.url());
    if (!target) throw new Error("Could not find the article's tab");
    await cdp.send("Extensions.triggerAction", { id: extensionId, targetId: target.targetId });
    await cdp.detach();
    const tab = await worker.evaluate(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]);
    const popup: Page = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 560 });
    await popup.addInitScript((original) => { chrome.tabs.query = async () => [original]; }, tab);
    await popup.goto(`${root}/popup.html`);
    await popup.getByRole("button", { name: "Save article", exact: true }).waitFor();
    await popup.getByLabel("Tags", { exact: false }).fill("Habits, Reading");
    await popup.getByLabel("Save content from this page").check();
    await popup.locator("body").screenshot({ path: path.join(output, "popup.png") });
    await popup.getByRole("button", { name: "Save article", exact: true }).click();
    await popup.locator("#status").filter({ hasText: "On your shelf" }).waitFor({ timeout: 60_000 });
    await popup.locator("body").screenshot({ path: path.join(output, "popup-saved.png") });
  } finally {
    await context.close();
    await rm(work, { recursive: true, force: true });
  }
}

await main();
