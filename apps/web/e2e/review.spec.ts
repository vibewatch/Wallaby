import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

import { signIn } from "./helpers";

test("old highlights come back in today's review, open at the highlight, and are scheduled by the answer", async ({ page }) => {
  await signIn(page);
  const unique = Date.now();
  const quotes = [`The moon pulls on the oceans ${unique}.`, `Two high tides a day ${unique}.`];
  const saved = await page.request.post("/api/entries", {
    data: { url: `https://review.example/${unique}`, title: `Review tides ${unique}`, content: `<article><p>Intro paragraph.</p><p>${quotes[0]}</p><p>${quotes[1]}</p></article>` },
  });
  expect(saved.status()).toBe(201);
  const entry = await saved.json() as { id: string };
  const ids: string[] = [];
  for (const quote of quotes) {
    const response = await page.request.post(`/api/entries/${entry.id}/annotations`, { data: { quote, text: quote === quotes[1] ? "Spring and neap" : "" } });
    expect(response.ok()).toBe(true);
    ids.push((await response.json() as { id: string }).id);
  }
  const prisma = new PrismaClient();
  try {
    // A highlight is first due a week after it was made.
    await prisma.annotation.updateMany({ where: { id: { in: ids } }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });

    await page.goto("/entries");
    const card = page.getByRole("region", { name: /highlights? from your reading/ });
    await expect(card.getByText(quotes[0])).toBeVisible();
    await expect(card.getByText("Spring and neap")).toBeVisible();

    await card.getByRole("button", { name: `Remembered: ${quotes[0].slice(0, 60)}` }).click();
    // The answered highlight leaves the day's list.
    await expect(card.getByText(quotes[0])).toHaveCount(0);
    await expect(card.getByText(quotes[1])).toBeVisible();
    const remembered = await prisma.annotation.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(remembered.reviewInterval).toBe(3);
    expect(remembered.reviewDueAt!.getTime() - Date.now()).toBeGreaterThan(2.9 * 86_400_000);

    await card.getByRole("link", { name: `Open the highlight in Review tides ${unique}` }).click();
    await expect(page).toHaveURL(new RegExp(`/entries/${entry.id}#annotation-${ids[1]}`));
    await expect(page.locator(`#annotation-${ids[1]}`)).toBeInViewport();
  } finally {
    await prisma.annotation.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  }
});

test("today's review can be turned off and its size chosen in settings", async ({ page }) => {
  await signIn(page);
  await page.goto("/entries/settings#review");
  const review = page.getByRole("group", { name: "Highlight review" });
  await expect(review.getByLabel("Show today's review")).toBeChecked();
  await review.getByLabel("Highlights to review each day").selectOption("3");
  await review.getByLabel(/Close the daily briefing/).check();
  await page.getByRole("button", { name: "Save listening settings" }).click();
  await expect(page.getByText("Listening settings saved.")).toBeVisible();
  const preferences = await (await page.request.get("/api/preferences")).json() as { review: unknown };
  expect(preferences.review).toEqual({ enabled: true, perDay: 3, inBriefing: true });
  await page.request.patch("/api/preferences", { data: { review: { enabled: true, perDay: 5, inBriefing: false } } });
});
