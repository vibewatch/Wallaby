import { createHash, randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { hash } from "bcryptjs";

import { signIn } from "./helpers";

test("sign-in uses self-hosted reference typography without demo credentials", async ({ page }) => {
  const fontRequests: string[] = [];
  page.on("request", (request) => { if (request.resourceType() === "font") fontRequests.push(request.url()); });
  await page.goto("/auth/signin");
  await expect(page.getByRole("heading", { name: "Your library awaits." })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("wallaby-demo");
  await expect(page.getByLabel("Username or email")).toHaveAttribute("placeholder", "Your username or email");
  await page.evaluate(() => document.fonts.ready);
  const family = await page.locator("body").evaluate((element) => getComputedStyle(element).fontFamily);
  expect(family.toLowerCase()).toContain("mona");
  expect(fontRequests.length).toBeGreaterThan(0);
  for (const url of fontRequests) expect(new URL(url).origin).toBe(new URL(page.url()).origin);
  await expect(page.locator(".access-note")).toContainText("instance administrator");
});

test("a real empty account can start a library, resume reading, and navigate clearly", async ({ page }, testInfo) => {
  const prisma = new PrismaClient();
  const username = `reader-${randomUUID().slice(0, 8)}`;
  const password = "isolated-reader-test-password";
  const reader = await prisma.user.create({
    data: { username, name: "A New Reader", passwordHash: await hash(password, 12), preference: { create: {} } },
  });
  const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  try {
    await signIn(page, username, password);
    await expect(page.getByRole("heading", { name: "Room for your next idea." })).toBeVisible();
    await expect(page.locator(".entry-card")).toHaveCount(0);
    await expect(page.locator('.sidebar-nav a[aria-current="page"]')).toHaveAccessibleName(/^Unread/);
    await noOverflow();
    await expect(page.locator(".library-header")).toHaveCSS("margin-bottom", "20px");
    await expect(page.locator(".add-entry > summary")).toHaveCSS("min-height", "44px");
    await page.screenshot({ path: testInfo.outputPath("library-empty.png"), fullPage: true });
    await page.locator(".empty-actions").getByRole("link", { name: "Save your first article" }).click();
    await expect(page.getByLabel("Article URL")).toBeVisible();

    const response = await page.request.post("/api/entries", { data: {
      url: `https://product-ui.example/${username}`,
      title: "A real idea, saved for later",
      content: `<article><p>${"An article worth keeping and returning to. ".repeat(120)}</p></article>`,
    } });
    expect(response.status()).toBe(201);
    const entry = await response.json() as { id: string };
    const progress = await page.request.post(`/api/entries/${entry.id}/progress`, { data: { progress: 0.42 } });
    expect(progress.status()).toBe(200);
    await page.goto("/entries");
    const resume = page.getByRole("link", { name: "Continue reading A real idea, saved for later" });
    await expect(resume).toContainText("42% read");
    await expect(page.locator(".bulk-toolbar")).toBeHidden();
    await page.getByLabel("Select A real idea, saved for later").check();
    await expect(page.locator(".bulk-toolbar")).toBeVisible();
    await page.getByLabel("Select A real idea, saved for later").uncheck();
    await expect(page.locator(".bulk-toolbar")).toBeHidden();
    await noOverflow();
    await expect(page.locator(".entry-list")).toHaveCSS("gap", "10px");
    await expect(page.locator(".entry-card-body")).toHaveCSS("padding-left", "16px");
    await expect(page.locator(".entry-card-body")).toHaveCSS("padding-top", "14px");
    await page.screenshot({ path: testInfo.outputPath("library-populated.png"), fullPage: true });

    await page.goto("/entries?view=starred");
    await expect(page.locator('.sidebar-nav a[aria-current="page"]')).toHaveAccessibleName(/^Starred/);
    await expect(page.getByRole("heading", { name: "Keep the standouts close." })).toBeVisible();
    await expect(page.locator(".continue-reading")).toHaveCount(0);
    await page.goto("/entries?q=no-match");
    await expect(page.getByRole("heading", { name: "No matching entries" })).toBeVisible();
    await page.getByRole("link", { name: "View all entries", exact: true }).click();
    await expect(page.locator(".entry-list")).toContainText("A real idea, saved for later");

    await page.goto("/entries/settings");
    await noOverflow();
    const sectionPadding = await page.locator(".settings-section").first().evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    expect(sectionPadding).toBeLessThanOrEqual(18);
    await page.getByRole("combobox", { name: "Colour theme" }).selectOption("dark");
    await page.getByRole("button", { name: "Save preferences" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.goto("/entries");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await noOverflow();
    await page.screenshot({ path: testInfo.outputPath("library-dark.png"), fullPage: true });
    await page.getByRole("link", { name: "Continue reading A real idea, saved for later" }).click();
    await expect(page.locator(".article-header h1")).toHaveText("A real idea, saved for later");
    await noOverflow();
    const readerPadding = await page.locator(".reader-article").evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    expect(readerPadding).toBeLessThanOrEqual(32);
    await page.screenshot({ path: testInfo.outputPath("reader.png"), fullPage: true });

    for (const width of [360, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/entries");
      await expect(page.locator(".library-page")).toHaveCSS("padding-top", width <= 720 ? "20px" : "28px");
      await expect(page.locator(".entry-title")).toBeVisible();
      await noOverflow();
      await page.goto("/entries/settings");
      await expect(page.getByRole("button", { name: "Save preferences" })).toBeVisible();
      await noOverflow();
    }
  } finally {
    await prisma.user.delete({ where: { id: reader.id } });
    await prisma.$disconnect();
  }
});

test("first-run setup is closed once an administrator exists", async ({ page }) => {
  // The e2e instance is bootstrapped, so setup must not be reachable or submittable.
  await page.goto("/setup");
  await expect(page).toHaveURL(/\/auth\/signin$/);
  await expect(page.getByRole("heading", { name: "Your library awaits." })).toBeVisible();
});

test("pages run only nonce-bearing scripts, so markup that slipped into an article stays inert", async ({ page, browser }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "The policy is the same for every browser profile");
  const prisma = new PrismaClient();
  await signIn(page);
  const created = await page.request.post("/api/entries", { data: { url: `https://csp.example/${randomUUID()}`, title: "Content policy fixture", content: "<article><p>Policy fixture.</p></article>" } });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: string };
  const shareToken = randomUUID();
  // Write past the sanitizer on purpose: the policy is the second line of defense.
  await prisma.entry.update({ where: { id }, data: { shareNonce: randomUUID(), shareTokenHash: createHash("sha256").update(shareToken).digest("hex"), sharedAt: new Date(), content: '<p>Policy fixture.</p><img src="data:," onerror="window.__wallabyInjected = true"><script>window.__wallabyInjected = true</script>' } });
  const anonymous = await browser.newContext();
  try {
    const response = await page.goto(`/entries/${id}`);
    const policy = response!.headers()["content-security-policy"];
    const scripts = policy.split(";").map((part) => part.trim()).find((part) => part.startsWith("script-src"))!;
    expect(scripts).toMatch(/'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
    expect(scripts).not.toContain("unsafe-inline");
    await expect(page.locator(".article-content")).toContainText("Policy fixture.");
    expect(await page.evaluate(() => (window as { __wallabyInjected?: boolean }).__wallabyInjected)).toBeUndefined();
    const nonce = /'nonce-([^']+)'/.exec(scripts)![1];
    expect(await page.locator("head script:not([src])").first().evaluate((script) => (script as HTMLScriptElement).nonce)).toBe(nonce);

    // The app's own scripts still hydrate: "/" is handled client-side.
    await page.goto("/entries");
    const search = page.getByRole("textbox", { name: "Search your library" });
    // Retried because the first press can land before hydration attaches the handler.
    await expect(async () => {
      await page.keyboard.press("/");
      await expect(search).toBeFocused({ timeout: 500 });
    }).toPass();

    const shared = await anonymous.newPage();
    const sharedResponse = await shared.goto(`/share/${shareToken}`);
    expect(sharedResponse!.headers()["content-security-policy"]).toContain("'strict-dynamic'");
    await expect(shared.locator(".article-content")).toContainText("Policy fixture.");
    expect(await shared.evaluate(() => (window as { __wallabyInjected?: boolean }).__wallabyInjected)).toBeUndefined();
  } finally {
    await anonymous.close();
    await page.request.delete(`/api/entries/${id}`);
    await prisma.$disconnect();
  }
});
