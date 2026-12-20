import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import { articleParagraphs, sourceFingerprint } from "../lib/ai/sources";
import { signIn } from "./helpers";

// The e2e server has no AI providers, so answers and translations are put in the database the way
// a finished request leaves them; making them is covered by lib/ai/library.integration.test.ts
// and lib/ai/translation.integration.test.ts.

async function saveArticle(page: import("@playwright/test").Page, label: string) {
  const unique = `${label}-${Date.now()}`;
  const saved = await page.request.post("/api/entries", {
    data: { url: `https://example.com/${unique}`, title: `Tides ${unique}`, content: `<article><h2>Tides</h2><p>${"The sea rises and falls. ".repeat(40)}</p><p>${"Ships wait for the water. ".repeat(40)}</p><p>The moon's gravity pulls the oceans.</p></article>` },
  });
  expect(saved.ok()).toBe(true);
  return await saved.json() as { id: string; title: string };
}

test("asks the library from the search box and opens a cited paragraph", async ({ page }) => {
  await signIn(page);
  const entry = await saveArticle(page, "library-ask");

  await page.goto("/entries");
  await page.getByLabel("Search your library").fill("what moves the tides");
  await page.getByRole("button", { name: "Ask my library" }).click();
  await expect(page).toHaveURL(/\/entries\/ask\?.*q=what\+moves\+the\+tides/);
  await expect(page.getByRole("heading", { name: "Ask my library", level: 1 })).toBeVisible();
  // The reader has no plan here (and the server no provider), so the page says why instead of asking.
  await expect(page.getByText(/not set up on this instance|comes with Wallaby Plus/)).toBeVisible();

  const prisma = new PrismaClient();
  const reader = await prisma.user.findUniqueOrThrow({ where: { username: "test-reader" } });
  const thread = await prisma.aiThread.create({
    data: {
      userId: reader.id,
      messages: { create: [
        { role: "user", content: "What moves the tides?", createdAt: new Date(Date.now() - 1_000) },
        { role: "assistant", content: "The moon's gravity [1].", sources: [{ n: 1, entryId: entry.id, title: entry.title, paragraph: 3 }] },
      ] },
    },
  });
  try {
    await page.goto("/entries/ask");
    await expect(page.getByText("The moon's gravity")).toBeVisible();
    await page.getByRole("list", { name: "Sources" }).getByRole("link", { name: entry.title }).click();
    await expect(page).toHaveURL(new RegExp(`/entries/${entry.id}#paragraph-3$`));
    const cited = page.locator(".article-content .is-cited");
    await expect(cited).toHaveText("The moon's gravity pulls the oceans.");
    await expect(cited).toBeInViewport();
  } finally {
    await prisma.aiThread.delete({ where: { id: thread.id } });
    await prisma.$disconnect();
  }
});

test("shows a translation under each paragraph and highlights it with the one read aloud", async ({ page }) => {
  await signIn(page);
  const entry = await saveArticle(page, "parallel");
  const prisma = new PrismaClient();
  const translations = ["潮汐", "海水涨落。", "船只等待潮水。", "月球引力牵引海洋。"];
  const source = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id }, select: { title: true, content: true } });
  const artifact = await prisma.aiArtifact.create({ data: {
    userId: (await prisma.user.findUniqueOrThrow({ where: { username: "test-reader" } })).id,
    entryId: entry.id, kind: "translation", language: "zh-CN", status: "ready", credits: 2, completedAt: new Date(),
    content: { language: "zh-CN", paragraphs: translations },
    options: { sourceFingerprint: sourceFingerprint(source.title, articleParagraphs(source.content)) },
  } });
  try {
    await page.goto(`/entries/${entry.id}`);
    await page.evaluate(() => window.localStorage.removeItem("wallaby:parallel"));
    const parallel = page.getByRole("button", { name: /Parallel · Chinese/ });
    await parallel.click();
    await expect(parallel).toHaveAttribute("aria-pressed", "true");
    const blocks = page.locator(".article-content.parallel-mode [data-translation]");
    await expect(blocks).toHaveCount(4);
    expect(await blocks.nth(3).evaluate((block) => getComputedStyle(block, "::after").content)).toBe(`"${translations[3]}"`);
    // The article's own text is unchanged, so reading aloud and highlights still line up.
    await expect(blocks.nth(3)).toHaveText("The moon's gravity pulls the oceans.");

    await page.evaluate(() => {
      const fake = { speak: () => {}, cancel: () => {}, getVoices: () => [], addEventListener: () => {}, removeEventListener: () => {} };
      Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
    });
    await page.getByRole("button", { name: "Listen" }).click();
    await expect(page.locator(".article-content .is-reading")).toHaveAttribute("data-translation", translations[0]);
    await page.getByRole("button", { name: "Stop listening" }).click();

    await parallel.click();
    await expect(page.locator(".article-content [data-translation]")).toHaveCount(0);
  } finally {
    await prisma.aiArtifact.delete({ where: { id: artifact.id } });
    await prisma.$disconnect();
  }
});

test("the plans page lists what the new features cost", async ({ page }) => {
  await signIn(page);
  await page.goto("/entries/plans");
  await expect(page.getByRole("cell", { name: "Ask a question across your library" })).toBeVisible();
  await expect(page.getByRole("cell", { name: /2 credits per 5,000 characters/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Daily briefing" })).toBeVisible();
});
