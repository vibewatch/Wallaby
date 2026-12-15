import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let db: typeof import("@/lib/db").db;
let feed: typeof import("@/lib/feed");
let userId: string;
let username: string;

const request = (path: string) => new Request(`https://read.example${path}`);

beforeAll(async () => {
  directory = join(".test-runs", `private-feed-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "feed.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  feed = await import("@/lib/feed");
  username = `feed-${randomUUID().slice(0, 8)}`;
  userId = (await db.user.create({ data: { username } })).id;
  await db.entry.create({ data: { userId, url: "https://example.com/tides", givenUrl: "https://example.com/tides", urlHash: "tides", title: "How tides work", content: "<p>The moon pulls.</p>" } });
});

afterAll(async () => {
  await db?.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  await rm(directory, { recursive: true, force: true });
});

describe("private feed tokens", () => {
  it("keeps only the token's hash and serves the feed to whoever has the token", async () => {
    const token = await feed.issueFeedToken(userId);
    const stored = await db.userPreference.findUniqueOrThrow({ where: { userId } });
    expect(stored.feedTokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(stored)).not.toContain(token);

    const response = await feed.renderPrivateFeed(request(`/feed/${username}/${token}/all`), { username, token, view: "all" });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("How tides work");
  });

  it("gives stored images signed links, as feed readers load them without signing in", async () => {
    vi.stubEnv("AUTH_SECRET", "a feed test secret that is long enough");
    const imageId = randomUUID();
    await db.entry.create({ data: { userId, url: "https://example.com/moon", givenUrl: "https://example.com/moon", urlHash: "moon", title: "The moon", content: `<p><img src="/media/${imageId}"></p>` } });
    const token = await feed.issueFeedToken(userId);
    const body = await (await feed.renderPrivateFeed(request(`/feed/${username}/${token}/all`), { username, token, view: "all" })).text();
    expect(body).toMatch(new RegExp(`/media/${imageId}\\?access=\\d+\\.[\\w-]{32}`));
    vi.unstubAllEnvs();
  });

  it("refuses a wrong token, another reader's name, and a token that was rotated or revoked", async () => {
    const old = await feed.issueFeedToken(userId);
    const current = await feed.issueFeedToken(userId);
    const status = async (name: string, token: string) => (await feed.renderPrivateFeed(request(`/feed/${name}/${token}/all`), { username: name, token, view: "all" })).status;
    expect(await status(username, old)).toBe(404);
    expect(await status(username, `${current}x`)).toBe(404);
    expect(await status(username, "")).toBe(404);
    expect(await status("someone-else", current)).toBe(404);
    // The stored hash itself is not a token.
    const { feedTokenHash } = await db.userPreference.findUniqueOrThrow({ where: { userId } });
    expect(await status(username, feedTokenHash!)).toBe(404);
    expect(await status(username, current)).toBe(200);

    await db.userPreference.update({ where: { userId }, data: { feedTokenHash: null } });
    expect(await status(username, current)).toBe(404);
  });
});
