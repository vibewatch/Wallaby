import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Only bearer tokens here: no cookie session.
vi.mock("@/auth", () => ({ auth: async () => null }));

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let tokens: typeof import("./api-tokens");
let apiAuth: typeof import("./api-auth");
let api: typeof import("./api");
let metrics: typeof import("./metrics");

const request = (method: string, token: string) => new Request("https://wallaby.example/api/entries", { method, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "wallaby-api-tokens-"));
  process.env.DATABASE_URL = `file:${join(directory, "tokens.db")}`;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env } });
  dbModule = await import("./db");
  tokens = await import("./api-tokens");
  apiAuth = await import("./api-auth");
  api = await import("./api");
  metrics = await import("./metrics");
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
    // An app's sign-in lasts a year; signing in again makes a new token.
    expect(Math.round((stored.expiresAt!.getTime() - Date.now()) / 86_400_000)).toBe(365);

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

describe("personal API tokens", () => {

  it("default to write access and no expiry", async () => {
    const user = await dbModule.db.user.create({ data: { username: "scripting-reader" } });
    const token = await tokens.issueApiToken(user.id, "Browser companion");
    expect(await dbModule.db.apiToken.findUniqueOrThrow({ where: { tokenHash: hashOf(token) } })).toMatchObject({ scope: "write", expiresAt: null });
    expect(await apiAuth.authenticateApiRequest(request("POST", token))).toBe(user.id);
  });

  it("with read access answer reads and refuse writes with 403", async () => {
    const user = await dbModule.db.user.create({ data: { username: "read-only-reader" } });
    const token = await tokens.issueApiToken(user.id, "Dashboard", { scope: "read" });
    expect(await apiAuth.authenticateApiRequest(request("GET", token))).toBe(user.id);
    expect(await apiAuth.authenticateApiRequest(request("HEAD", token))).toBe(user.id);
    const handler = api.apiRoute(async (incoming: Request) => {
      const userId = await apiAuth.authenticateApiRequest(incoming);
      return userId ? Response.json({ userId }, { status: 201 }) : apiAuth.unauthorized();
    });
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const response = await handler(request(method, token));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: "insufficient_scope" } });
    }
  });

  it("can expire, and an expired or unknown token is refused and counted", async () => {
    const user = await dbModule.db.user.create({ data: { username: "expiring-reader" } });
    const token = await tokens.issueApiToken(user.id, "Trial script", { expiresInDays: 30 });
    const stored = await dbModule.db.apiToken.findUniqueOrThrow({ where: { tokenHash: hashOf(token) } });
    expect(Math.round((stored.expiresAt!.getTime() - Date.now()) / 86_400_000)).toBe(30);
    expect(await apiAuth.authenticateApiRequest(request("GET", token))).toBe(user.id);

    const before = metrics.authFailures.get({ kind: "api_token" });
    await dbModule.db.apiToken.update({ where: { id: stored.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect(await apiAuth.authenticateApiRequest(request("GET", token))).toBeNull();
    expect(await apiAuth.authenticateApiRequest(request("GET", "wby_not-a-token"))).toBeNull();
    expect(metrics.authFailures.get({ kind: "api_token" })).toBe(before + 2);
  });
});

describe("GET /api/me", () => {
  it("names the token's account and nothing else, uncached", async () => {
    const { GET } = await import("@/app/api/me/route");
    const user = await dbModule.db.user.create({ data: { username: "phone-owner", email: "owner@example.test" } });
    const token = await tokens.issueApiToken(user.id, "Phone", { scope: "read" });
    const response = await GET(request("GET", token));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ id: user.id, username: "phone-owner" });
    expect((await GET(request("GET", "wby_not-a-token"))).status).toBe(401);
  });
});

describe("POST /api/tokens", () => {
  it("refuses an oversized body without reading it all, though nobody is signed in yet", async () => {
    const { POST } = await import("@/app/api/tokens/route");
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const response = await POST(new Request("https://wallaby.example/api/tokens", { method: "POST", body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(413);
    // 64 KB is four 16 KB chunks; the rest of the 16 MB is never pulled.
    expect(pulled).toBeLessThan(10);
  });
});
