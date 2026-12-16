import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let twoFactor: typeof import("./two-factor");

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-two-factor-"));
  process.env.DATABASE_URL = `file:${join(directory, "two-factor.db")}`;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  twoFactor = await import("./two-factor");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("email challenges and trusted devices", () => {
  it("verifies delivered codes, consumes grants once, and revokes trusted devices", async () => {
    const { db } = dbModule;
    const user = await db.user.create({ data: { username: "two-factor-reader", email: "two-factor@example.test" } });
    let setupCode = "";
    await twoFactor.createEmailSetup(user.id, async ({ code, purpose, to }) => {
      expect(purpose).toBe("setup");
      expect(to).toBe(user.email);
      setupCode = code;
    });
    expect((await twoFactor.confirmEmailSetup(user.id, setupCode === "000000" ? "000001" : "000000")).ok).toBe(false);
    await db.apiToken.create({ data: { userId: user.id, name: "Phone", tokenHash: `before-${user.id}` } });
    expect((await twoFactor.confirmEmailSetup(user.id, setupCode)).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorMethod).toBe("EMAIL");
    // Apps signed in without the second step sign in again with it.
    expect(await db.apiToken.count({ where: { userId: user.id } })).toBe(0);

    let loginCode = "";
    const challengeToken = await twoFactor.createLoginChallenge(user.id, "EMAIL", async ({ code, purpose }) => {
      expect(purpose).toBe("sign-in");
      loginCode = code;
    });
    expect(await twoFactor.getLoginChallenge(challengeToken)).toMatchObject({ method: "EMAIL" });
    expect((await twoFactor.verifyLoginChallenge(challengeToken, loginCode === "999999" ? "999998" : "999999")).ok).toBe(false);
    const verified = await twoFactor.verifyLoginChallenge(challengeToken, loginCode);
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error("Email challenge should have produced a sign-in grant");
    expect((await twoFactor.verifyLoginChallenge(challengeToken, loginCode)).ok).toBe(false);
    expect((await twoFactor.consumeSignInGrant(verified.grant))?.id).toBe(user.id);
    expect(await twoFactor.consumeSignInGrant(verified.grant)).toBeNull();

    const device = await twoFactor.registerTrustedDevice(user.id);
    expect(await twoFactor.isTrustedDevice(user.id, device.token)).toBe(true);
    expect(await twoFactor.revokeTrustedDevices(user.id)).toBe(1);
    expect(await twoFactor.isTrustedDevice(user.id, device.token)).toBe(false);

    await db.apiToken.create({ data: { userId: user.id, name: "Phone", tokenHash: `during-${user.id}` } });
    await twoFactor.disableTwoFactor(user.id);
    expect(await db.apiToken.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("authenticator codes", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  // Setup hashes recovery codes, and each refused code is also checked against them, with bcrypt.
  it("accept each code once, so one seen over a shoulder or relayed by a phishing page cannot be replayed", { timeout: 30_000 }, async () => {
    vi.stubEnv("TWO_FACTOR_KEY", Buffer.alloc(32, 7).toString("base64"));
    const { db } = dbModule;
    const start = Date.parse("2030-01-01T00:00:10Z");
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    const user = await db.user.create({ data: { username: "totp-reader" } });
    const { secret } = await twoFactor.createTotpSetup(user.id);
    expect((await twoFactor.confirmTotpSetup(user.id, twoFactor.generateTotp(secret))).ok).toBe(true);

    const signIn = async (code: string) => twoFactor.verifyLoginChallenge(await twoFactor.createLoginChallenge(user.id, "TOTP"), code);
    // The code that confirmed setup is spent.
    expect((await signIn(twoFactor.generateTotp(secret))).ok).toBe(false);

    vi.setSystemTime(start + 30_000);
    const next = twoFactor.generateTotp(secret);
    expect((await signIn(next)).ok).toBe(true);
    // Still inside its validity window, but already used.
    expect((await signIn(next)).ok).toBe(false);
    // An older code, though within the allowed drift, is not accepted after a newer one.
    expect((await signIn(twoFactor.generateTotp(secret, start))).ok).toBe(false);

    vi.setSystemTime(start + 60_000);
    expect((await signIn(twoFactor.generateTotp(secret))).ok).toBe(true);
  });
});
