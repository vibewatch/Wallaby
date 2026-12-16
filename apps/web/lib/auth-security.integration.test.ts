import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Concurrent guesses are SQLite write transactions that wait on each other; slow CI runners need longer.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let twoFactor: typeof import("./two-factor");
let passwords: typeof import("./password-auth");
let metrics: typeof import("./metrics");

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-auth-security-"));
  process.env.DATABASE_URL = `file:${join(directory, "auth.db")}`;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  twoFactor = await import("./two-factor");
  passwords = await import("./password-auth");
  metrics = await import("./metrics");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

const password = "correct horse battery";

async function createUser(twoFactorMethod: "NONE" | "EMAIL" = "NONE") {
  const username = `reader-${randomUUID().slice(0, 8)}`;
  return dbModule.db.user.create({ data: { username, email: `${username}@example.test`, passwordHash: await hash(password, 4), twoFactorMethod } });
}

/** Starts an email challenge and returns its token and the code that was "sent". */
async function emailChallenge(userId: string): Promise<{ token: string; code: string }> {
  let code = "";
  const token = await twoFactor.createLoginChallenge(userId, "EMAIL", async (message) => { code = message.code; });
  return { token, code };
}

const wrong = (code: string, offset = 1) => String((Number(code) + offset) % 1_000_000).padStart(6, "0");

describe("password failures", () => {
  it("count per account, whether the username or the email was typed", async () => {
    const user = await createUser();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect((await passwords.verifyPasswordCredentials(user.username, "wrong password")).status).toBe("invalid");
      await passwords.verifyPasswordCredentials(user.email!.toUpperCase(), "wrong password");
    }
    expect((await passwords.verifyPasswordCredentials(user.username, password)).status).toBe("limited");
  });

  it("are counted in the authentication failure metric without user data", async () => {
    const before = metrics.authFailures.get({ kind: "password" });
    await passwords.verifyPasswordCredentials("nobody-here", "wrong password");
    expect(metrics.authFailures.get({ kind: "password" })).toBe(before + 1);
  });

  it("from one address block that address, not the owner signing in from another", async () => {
    const user = await createUser();
    const stranger = new Headers({ "x-forwarded-for": "198.51.100.23" });
    const owner = new Headers({ "x-forwarded-for": "203.0.113.40" });
    for (let attempt = 0; attempt < 7; attempt += 1) expect((await passwords.verifyPasswordCredentials(user.username, "wrong password", stranger)).status).toBe("invalid");
    expect((await passwords.verifyPasswordCredentials(user.username, "wrong password", stranger)).status).toBe("limited");
    expect((await passwords.verifyPasswordCredentials(user.username, password, stranger)).status).toBe("limited");
    expect((await passwords.verifyPasswordCredentials(user.username, password, owner)).status).toBe("authenticated");
  });

  it("from everywhere together stop at the account's ceiling", async () => {
    const user = await createUser();
    await dbModule.db.authThrottle.create({ data: { key: `account:${user.id}`, failures: 99, windowStartedAt: new Date() } });
    const elsewhere = new Headers({ "x-forwarded-for": "192.0.2.77" });
    expect((await passwords.verifyPasswordCredentials(user.username, "wrong password", elsewhere)).status).toBe("limited");
    expect((await passwords.verifyPasswordCredentials(user.username, password, new Headers({ "x-forwarded-for": "192.0.2.78" }))).status).toBe("limited");
  });

  it("of the current password have a budget of their own within the account's ceiling", async () => {
    const user = await createUser();
    const before = metrics.authFailures.get({ kind: "current_password" });
    for (let attempt = 0; attempt < 7; attempt += 1) expect(await passwords.verifyCurrentPassword(user.id, "wrong password")).toBe("invalid");
    expect(await passwords.verifyCurrentPassword(user.id, "wrong password")).toBe("limited");
    expect(await passwords.verifyCurrentPassword(user.id, password)).toBe("limited");
    // A stolen session guessing in Settings does not lock the owner's sign-in.
    expect((await passwords.verifyPasswordCredentials(user.username, password)).status).toBe("authenticated");
    expect(metrics.authFailures.get({ kind: "current_password" })).toBe(before + 8);
  });

  it("are forgotten after the right current password", async () => {
    const user = await createUser();
    for (let attempt = 0; attempt < 5; attempt += 1) await passwords.verifyCurrentPassword(user.id, "wrong password");
    expect(await passwords.verifyCurrentPassword(user.id, password)).toBe("valid");
    for (let attempt = 0; attempt < 5; attempt += 1) expect(await passwords.verifyCurrentPassword(user.id, "wrong password")).toBe("invalid");
  });
});

describe("two-step sign-in codes", () => {
  it("each use an attempt even when sent at the same time", async () => {
    const user = await createUser("EMAIL");
    const { token, code } = await emailChallenge(user.id);
    const guesses = await Promise.all(Array.from({ length: 5 }, (_, index) => twoFactor.verifyLoginChallenge(token, wrong(code, index + 1))));
    expect(guesses.every((guess) => !guess.ok)).toBe(true);
    // All five attempts are used, so even the right code is refused.
    expect((await twoFactor.verifyLoginChallenge(token, code)).ok).toBe(false);
  });

  it("are limited per account across challenges, and a correct password does not reset the count", async () => {
    const user = await createUser("EMAIL");
    const before = metrics.authFailures.get({ kind: "two_factor" });
    for (let round = 0; round < 2; round += 1) {
      expect((await passwords.verifyPasswordCredentials(user.username, password)).status).toBe("authenticated");
      const { token, code } = await emailChallenge(user.id);
      for (let attempt = 0; attempt < 5; attempt += 1) await twoFactor.verifyLoginChallenge(token, wrong(code, attempt + 1));
    }
    expect(metrics.authFailures.get({ kind: "two_factor" })).toBe(before + 10);
    expect((await passwords.verifyPasswordCredentials(user.username, password)).status).toBe("authenticated");
    const { token, code } = await emailChallenge(user.id);
    expect(await twoFactor.verifyLoginChallenge(token, code)).toMatchObject({ ok: false, limited: true });
  });

  it("can't be guessed on several challenges at once: a new challenge ends the one before", async () => {
    const user = await createUser("EMAIL");
    const first = await emailChallenge(user.id);
    const second = await emailChallenge(user.id);
    const guesses = await Promise.all([first, second].flatMap(({ token, code }) =>
      Array.from({ length: 5 }, (_, attempt) => twoFactor.verifyLoginChallenge(token, wrong(code, attempt + 1)))));
    expect(guesses.slice(0, 5).every((guess) => !guess.ok && guess.error.includes("expired"))).toBe(true);
    expect(guesses.every((guess) => !guess.ok)).toBe(true);
  });

  it("can be requested only so often per account", async () => {
    const user = await createUser("EMAIL");
    for (let attempt = 0; attempt < 10; attempt += 1) await emailChallenge(user.id);
    await expect(emailChallenge(user.id)).rejects.toBeInstanceOf(twoFactor.TwoFactorRateLimitedError);
  });
});

describe("email two-step setup codes", () => {
  it("each use an attempt even when sent at the same time", async () => {
    const user = await createUser();
    let code = "";
    await twoFactor.createEmailSetup(user.id, async (message) => { code = message.code; });
    const guesses = await Promise.all(Array.from({ length: 5 }, (_, index) => twoFactor.confirmEmailSetup(user.id, wrong(code, index + 1))));
    expect(guesses.every((guess) => !guess.ok)).toBe(true);
    expect((await twoFactor.confirmEmailSetup(user.id, code)).ok).toBe(false);
  });

  it("can be sent only so often per account", async () => {
    const user = await createUser();
    for (let attempt = 0; attempt < 5; attempt += 1) await twoFactor.createEmailSetup(user.id, async () => undefined);
    await expect(twoFactor.createEmailSetup(user.id, async () => undefined)).rejects.toBeInstanceOf(twoFactor.TwoFactorRateLimitedError);
  });
});
