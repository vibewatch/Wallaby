import { Prisma, PrismaClient } from "@prisma/client";
import { expect, type Page } from "@playwright/test";

export async function signIn(page: Page, username = "test-reader", password = "wallaby-test-password") {
  await page.goto("/auth/signin");
  await page.getByLabel("Username or email").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/entries/);
}

/** Runs `body` and then restores the reader's preferences exactly as they were, whatever it changed. */
export async function preservingPreferences<T>(body: () => Promise<T>, username = "test-reader"): Promise<T> {
  const prisma = new PrismaClient();
  const user = await prisma.user.findUniqueOrThrow({ where: { username }, include: { preference: true } });
  try { return await body(); }
  finally {
    if (user.preference) {
      const { id, userId, ...values } = user.preference;
      await prisma.userPreference.update({ where: { id, userId }, data: { ...values, briefingSource: values.briefingSource ?? Prisma.DbNull } });
    }
    await prisma.$disconnect();
  }
}

/** Removes the reader's tags with these labels, for test cleanup. */
export async function deleteTags(page: Page, labels: string[]) {
  const tags = await (await page.request.get("/api/tags")).json() as { id: string; label: string }[];
  for (const tag of tags.filter(({ label }) => labels.includes(label))) await page.request.delete(`/api/tags/${tag.id}`);
}
