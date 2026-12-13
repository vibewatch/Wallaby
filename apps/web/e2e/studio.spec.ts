import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import { signIn } from "./helpers";

// The e2e server has no AI providers configured, so these check the Studio pages and their
// free parts; generation itself is covered by lib/ai/studio.integration.test.ts.
test("reader finds Studio, gathers a notebook, and listens with the browser's voice", async ({ page }) => {
  await signIn(page);
  const unique = Date.now();
  const title = `Studio reading ${unique}`;
  const saved = await page.request.post("/api/entries", {
    data: { url: `https://example.com/studio-${unique}`, title, content: `<article><h2>First</h2><p>${"A paragraph worth hearing. ".repeat(10)}</p><p>Second paragraph.</p></article>` },
  });
  expect(saved.ok()).toBe(true);
  const { id } = await saved.json() as { id: string };

  await page.goto("/entries/plans");
  await expect(page.getByRole("heading", { name: "Plans", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Plus" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pro" })).toBeVisible();
  await expect(page.getByText("Your plan", { exact: true }).first()).toBeVisible();

  await page.goto(`/entries/${id}`);
  await page.getByRole("tab", { name: /Assistant/ }).click();
  await expect(page.getByRole("heading", { name: "Ask this article" })).toBeVisible();
  // Without providers the features say so instead of offering a button that fails.
  await expect(page.getByText(/not set up on this instance/).first()).toBeVisible();

  // Listening highlights the paragraph being read, with the browser's own voices.
  await page.evaluate(() => {
    const fake = { speak: (utterance: SpeechSynthesisUtterance) => { (window as unknown as { spoken: string[] }).spoken.push(utterance.text); }, cancel: () => {}, getVoices: () => [], addEventListener: () => {}, removeEventListener: () => {} };
    (window as unknown as { spoken: string[] }).spoken = [];
    Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
  });
  await page.getByRole("button", { name: "Listen" }).click();
  await expect(page.getByRole("region", { name: "Read aloud" })).toBeVisible();
  await expect(page.locator(".article-content .is-reading")).toHaveText("First");
  await page.getByRole("button", { name: "Next paragraph" }).click();
  await expect(page.locator(".article-content .is-reading")).toContainText("A paragraph worth hearing.");
  await page.getByRole("button", { name: "Stop listening" }).click();
  await expect(page.locator(".article-content .is-reading")).toHaveCount(0);

  await page.getByLabel("Notebook", { exact: true }).selectOption("new");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/\/entries\/notebooks\/[^/]+$/);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Sources" }).getByRole("link", { name: new RegExp(title) })).toBeVisible();

  await page.goto("/entries/notebooks");
  await expect(page.getByRole("link", { name: new RegExp(title) })).toBeVisible();
});

// The real Paradee model, run in the browser: the server only serves the files from public/tts.
test("subscribers hear the natural voice on their own device, word by word", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop-chrome", "One run of the on-device model is enough");
  test.setTimeout(120_000);
  const prisma = new PrismaClient();
  const reader = await prisma.user.findUniqueOrThrow({ where: { username: "test-reader" } });
  await prisma.subscription.upsert({ where: { userId: reader.id }, create: { userId: reader.id, plan: "plus", status: "active", source: "admin" }, update: { plan: "plus", status: "active", source: "admin" } });
  try {
    await signIn(page);
    const unique = Date.now();
    const saved = await page.request.post("/api/entries", {
      data: { url: `https://example.com/voice-${unique}`, title: `Voice ${unique}`, content: "<article><p>The tide comes in twice a day.</p><p>The moon pulls the sea.</p></article>" },
    });
    const { id } = await saved.json() as { id: string };
    const requests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      // blob: URLs are the speech made on the device; only network requests count.
      if (url.protocol.startsWith("http") || url.protocol.startsWith("ws")) requests.push(url.host);
    });

    await page.goto(`/entries/${id}`);
    await page.getByRole("button", { name: "Listen" }).click();
    await page.getByRole("radio", { name: "Natural voice" }).click();
    await expect(page.getByLabel("Natural voice")).toHaveValue("af_heart");
    await page.getByRole("button", { name: "Play" }).click();

    await expect(page.getByText("Paragraph 1 of 2")).toBeVisible({ timeout: 90_000 });
    await expect(page.locator(".article-content .is-reading")).toHaveText("The tide comes in twice a day.");
    // The spoken word is marked with a CSS Custom Highlight inside the paragraph.
    await expect.poll(() => page.evaluate(() => {
      const highlight = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get("wallaby-spoken-word");
      const range = highlight ? [...highlight][0] : null;
      return range ? range.toString() : "";
    }), { timeout: 30_000 }).toMatch(/^(The|tide|comes|in|twice|a|day)$/);
    await expect.poll(() => page.locator(".listen-bar audio").evaluate((audio: HTMLAudioElement) => audio.currentTime), { timeout: 30_000 }).toBeGreaterThan(0);

    // It moves on to the next paragraph by itself, and the choice is remembered.
    await expect(page.locator(".article-content .is-reading")).toHaveText("The moon pulls the sea.", { timeout: 60_000 });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("wallaby:listen") ?? "{}").mode)).toBe("natural");
    // Nothing but Wallaby itself was contacted: the voice and the article stay on the device.
    expect(new Set(requests)).toEqual(new Set([new URL(page.url()).host]));
    await page.getByRole("button", { name: "Stop listening" }).click();
  } finally {
    await prisma.subscription.deleteMany({ where: { userId: reader.id } });
    await page.evaluate(() => localStorage.removeItem("wallaby:listen")).catch(() => undefined);
    await prisma.$disconnect();
  }
});
