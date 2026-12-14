import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let tokens: typeof import("./api-tokens");

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-api-tokens-"));
  process.env.DATABASE_URL = `file:${join(directory, "tokens.db")}`;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  tokens = await import("./api-tokens");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

describe("signing an app in for a personal API token", () => {
  it("issues a token named after the device, and refuses a wrong password without saying which part was wrong", async () => {
    const { db } = dbModule;
    const user = await db.user.create({ data: { username: "phone-reader", email: "phone@example.test", passwordHash: await hash("correct horse", 4) } });

    const signedIn = await tokens.signInForToken({ username: "phone-reader", password: "correct horse", deviceName: "Pixel 9 (Android app)" });
    expect(signedIn.status).toBe("issued");
    if (signedIn.status !== "issued") throw new Error("expected a token");
    expect(signedIn.token).toMatch(/^wby_/);
    const stored = await db.apiToken.findUniqueOrThrow({ where: { tokenHash: hashOf(signedIn.token) } });
    expect(stored).toMatchObject({ userId: user.id, name: "Pixel 9 (Android app)" });

    expect(await tokens.signInForToken({ username: "phone-reader", password: "wrong", deviceName: "x" })).toEqual({ status: "invalid" });
    expect(await tokens.signInForToken({ username: "nobody", password: "wrong", deviceName: "x" })).toEqual({ status: "invalid" });
  });

  it("asks for the second step, then issues the token once for a valid code", async () => {
    const { db } = dbModule;
    const user = await db.user.create({ data: { username: "careful-reader", email: "careful@example.test", passwordHash: await hash("long passphrase", 4), twoFactorMethod: "EMAIL" } });
    let code = "";
    const first = await tokens.signInForToken({ username: "careful@example.test", password: "long passphrase", deviceName: "iPhone (iOS app)" }, undefined, async (message) => { code = message.code; });
    expect(first).toMatchObject({ status: "two_factor", method: "EMAIL" });
    if (first.status !== "two_factor") throw new Error("expected a challenge");
    expect(first.destination).not.toContain("careful@example.test");
    expect(await db.apiToken.count({ where: { userId: user.id } })).toBe(0);

    const wrong = await tokens.confirmTokenSignIn({ challenge: first.challenge, code: code === "000000" ? "000001" : "000000", deviceName: "iPhone (iOS app)" });
    expect(wrong.status).toBe("code_invalid");
    const confirmed = await tokens.confirmTokenSignIn({ challenge: first.challenge, code, deviceName: "iPhone (iOS app)" });
    expect(confirmed.status).toBe("issued");
    expect(await db.apiToken.count({ where: { userId: user.id, name: "iPhone (iOS app)" } })).toBe(1);
    // The challenge is spent.
    expect((await tokens.confirmTokenSignIn({ challenge: first.challenge, code, deviceName: "again" })).status).toBe("code_invalid");
  });

  it("is throttled like the web's sign-in", async () => {
    const { db } = dbModule;
    await db.user.create({ data: { username: "guessed-reader", passwordHash: await hash("secret", 4) } });
    let last: Awaited<ReturnType<typeof tokens.signInForToken>> | undefined;
    for (let attempt = 0; attempt < 9; attempt += 1) last = await tokens.signInForToken({ username: "guessed-reader", password: `guess ${attempt}`, deviceName: "x" });
    expect(last).toEqual({ status: "limited" });
    // Even the right password waits until the block ends.
    expect(await tokens.signInForToken({ username: "guessed-reader", password: "secret", deviceName: "x" })).toEqual({ status: "limited" });
  });
});
