import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { hash } from "bcryptjs";

import { signIn } from "./helpers";

test("signing out of all browsers ends every session of the account, and only its own", async ({ browser }, testInfo) => {
  const prisma = new PrismaClient();
  const username = `sessions-${testInfo.project.name}-${Date.now()}`;
  const password = "a long enough session passphrase";
  const user = await prisma.user.create({ data: { username, passwordHash: await hash(password, 4), preference: { create: {} } } });
  const laptop = await browser.newContext();
  const phone = await browser.newContext();
  const someoneElse = await browser.newContext();
  try {
    const here = await laptop.newPage();
    const there = await phone.newPage();
    const other = await someoneElse.newPage();
    await signIn(here, username, password);
    await signIn(there, username, password);
    await signIn(other);

    await here.goto("/entries/settings");
    await here.getByRole("button", { name: "Sign out of all browsers" }).click();
    await expect(here).toHaveURL(/\/auth\/signin/);

    // The other browser's cookie is still there but no longer opens the library, nor the API.
    await there.goto("/entries");
    await expect(there).toHaveURL(/\/auth\/signin/);
    expect((await there.request.get("/api/entries")).status()).toBe(401);
    // Another account's session is untouched.
    expect((await other.request.get("/api/entries")).status()).toBe(200);

    // Signing in again works as before.
    await signIn(there, username, password);
  } finally {
    await Promise.all([laptop.close(), phone.close(), someoneElse.close()]);
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
});
