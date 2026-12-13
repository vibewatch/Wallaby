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
