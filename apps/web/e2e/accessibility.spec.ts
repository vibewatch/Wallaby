import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { preservingPreferences, signIn } from "./helpers";

/** WCAG 2.x A and AA rules; the key pages must have no critical or serious findings. */
async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = results.violations
    .filter((violation) => violation.impact === "critical" || violation.impact === "serious")
    .map((violation) => ({ rule: violation.id, impact: violation.impact, help: violation.help, targets: violation.nodes.slice(0, 5).map((node) => `${node.target.join(" ")} — ${node.failureSummary?.split("\n").slice(1).join(" ")}`) }));
  expect.soft(serious, `${label}: ${JSON.stringify(serious, null, 2)}`).toEqual([]);
}

async function savedEntry(page: Page): Promise<string> {
  const unique = Date.now();
  const response = await page.request.post("/api/entries", {
    data: {
      url: `https://example.com/accessible-${unique}`,
      title: `Reading without barriers ${unique}`,
      tags: ["accessibility"],
      content: `<article><h2>Why it matters</h2><p>${"Readers use screen readers, magnifiers, and their keyboards. ".repeat(8)}</p><blockquote><p>A quoted thought.</p></blockquote><p><a href="https://example.com/more">Read more</a></p></article>`,
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json() as { id: string }).id;
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("library, reader, Studio panel, and settings have no serious axe findings", async ({ page }) => {
      await signIn(page);
      const id = await savedEntry(page);

      await page.goto("/entries");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoSeriousViolations(page, "library");

      await page.goto(`/entries/${id}`);
      await expect(page.locator(".article-content[data-annotator-ready='true']")).toBeVisible();
      await page.getByRole("tab", { name: /Notes/ }).click();
      await expectNoSeriousViolations(page, "reader");

      await page.getByRole("tab", { name: /Assistant/ }).click();
      await expect(page.getByRole("heading", { name: "Ask this article" })).toBeVisible();
      await expectNoSeriousViolations(page, "Studio panel");

      await page.goto("/entries/settings");
      await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
      await expectNoSeriousViolations(page, "settings");
    });
  });
}

test("the reader's tab list and listen button work from the keyboard", async ({ page }) => {
  await signIn(page);
  const id = await savedEntry(page);
  await page.goto(`/entries/${id}`);
  const notes = page.getByRole("tab", { name: /Notes/ });
  await notes.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /Assistant/ })).toBeFocused();
  await expect(page.getByRole("tab", { name: /Assistant/ })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(notes).toHaveAttribute("aria-selected", "true");

  // Narration states are announced once each, not per word.
  await page.evaluate(() => {
    const fake = { speak: () => {}, cancel: () => {}, pause: () => {}, resume: () => {}, getVoices: () => [], addEventListener: () => {}, removeEventListener: () => {} };
    Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
  });
  await page.getByRole("button", { name: "Listen" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /Reading aloud/ })).toBeAttached();
});

test("dyslexia-friendly reader options are saved and applied", async ({ page }) => {
  await preservingPreferences(async () => {
    await signIn(page);
    const id = await savedEntry(page);
    await page.goto("/entries/settings");
    await page.getByLabel("Reader typeface").selectOption("dyslexic");
    await page.getByLabel("Letter spacing").fill("0.12");
    await page.getByLabel("Background tint").selectOption("cream");
    await page.getByRole("button", { name: "Save preferences" }).click();
    await expect(page.getByLabel("Reader typeface")).toHaveValue("dyslexic");

    await page.goto(`/entries/${id}`);
    const article = page.locator(".reader-article");
    await expect(article).toHaveAttribute("data-tint", "cream");
    const style = await page.locator(".article-content").evaluate((element) => {
      const computed = getComputedStyle(element);
      return { font: computed.fontFamily, spacing: computed.letterSpacing };
    });
    expect(style.font).toMatch(/OpenDyslexic|dyslexic/i);
    expect(style.spacing).not.toBe("normal");
  });
});
