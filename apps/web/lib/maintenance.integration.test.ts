import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
// Each pruning scenario seeds and removes many records; leave headroom when the full suite saturates the CPU.
vi.setConfig({ testTimeout: 30_000 });
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let dbModule: typeof import("./db");
let maintenance: typeof import("./maintenance");

beforeAll(async () => {
  directory = join(".test-runs", `maintenance-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "maintenance.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], {
    cwd: webRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  dbModule = await import("./db");
  maintenance = await import("./maintenance");
}, 30_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("pruneExpiredRecords", () => {
  it("removes only records the app would already reject, and keeps import history", async () => {
    const { db } = dbModule;
    const now = new Date("2026-09-01T12:00:00Z");
    const past = new Date(now.getTime() - 60_000);
    const future = new Date(now.getTime() + 60_000);
    const user = await db.user.create({ data: { username: `prune-${randomUUID().slice(0, 8)}` } });
    const userId = user.id;
    const both = async (create: (expiresAt: Date, suffix: string) => Promise<unknown>) => {
      await create(past, "old");
      await create(future, "live");
    };
    await both((expiresAt, suffix) => db.signInGrant.create({ data: { userId, tokenHash: `grant-${suffix}`, expiresAt } }));
    await both((expiresAt, suffix) => db.twoFactorChallenge.create({ data: { userId, tokenHash: `challenge-${suffix}`, method: "TOTP", expiresAt } }));
    await both((expiresAt, suffix) => db.trustedDevice.create({ data: { userId, tokenHash: `device-${suffix}`, expiresAt } }));
    await both((expiresAt, suffix) => db.passwordResetToken.create({ data: { userId, tokenHash: `reset-${suffix}`, expiresAt } }));
    await both((expires, suffix) => db.session.create({ data: { userId, sessionToken: `session-${suffix}`, expires } }));
    await both((expiresAt, suffix) => db.apiToken.create({ data: { userId, name: `token-${suffix}`, tokenHash: `api-${suffix}`, expiresAt } }));

    const day = 24 * 60 * 60 * 1_000;
    await db.authThrottle.create({ data: { key: "stale", windowStartedAt: new Date(now.getTime() - 2 * day), updatedAt: new Date(now.getTime() - 2 * day) } });
    await db.authThrottle.create({ data: { key: "recent", windowStartedAt: past, updatedAt: past } });
    await db.authThrottle.create({ data: { key: "still-blocked", windowStartedAt: new Date(now.getTime() - 2 * day), updatedAt: new Date(now.getTime() - 2 * day), blockedUntil: future } });

    const job = async (completedAt: Date | null, status: string) => db.importJob.create({ data: {
      userId, source: "wallabag", status, completedAt,
      items: { create: [{ position: 0, payload: { url: "https://example.com/a" } }, { position: 1, payload: { url: "https://example.com/b" } }] },
    } });
    const oldJob = await job(new Date(now.getTime() - 40 * day), "completed");
    const recentJob = await job(new Date(now.getTime() - 5 * day), "completed");
    const oldPending = await job(null, "pending");

    const preview = await maintenance.pruneExpiredRecords({ now, dryRun: true });
    expect(preview).toMatchObject({ signInGrants: 1, twoFactorChallenges: 1, trustedDevices: 1, passwordResetTokens: 1, sessions: 1, apiTokens: 1, authThrottles: 1, importItems: 2 });
    expect(await db.signInGrant.count()).toBe(2);

    expect(await maintenance.pruneExpiredRecords({ now })).toEqual(preview);
    expect((await db.signInGrant.findMany()).map(({ tokenHash }) => tokenHash)).toEqual(["grant-live"]);
    expect((await db.passwordResetToken.findMany()).map(({ tokenHash }) => tokenHash)).toEqual(["reset-live"]);
    expect((await db.authThrottle.findMany({ orderBy: { key: "asc" } })).map(({ key }) => key)).toEqual(["recent", "still-blocked"]);
    expect(await db.importJob.count()).toBe(3);
    expect(await db.importJobItem.count({ where: { jobId: oldJob.id } })).toBe(0);
    expect(await db.importJobItem.count({ where: { jobId: { in: [recentJob.id, oldPending.id] } } })).toBe(4);

    expect(Object.values(await maintenance.pruneExpiredRecords({ now })).every((count) => count === 0)).toBe(true);
  });

  it("bounds what grows with time: feed imports, failed Studio items, unread speech plans, and old feed items", async () => {
    const { db } = dbModule;
    const now = new Date("2026-10-01T12:00:00Z");
    const day = 24 * 60 * 60 * 1_000;
    const ago = (days: number) => new Date(now.getTime() - days * day);
    const userId = (await db.user.create({ data: { username: `growth-${randomUUID().slice(0, 8)}` } })).id;
    const entryId = (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/", title: "Tides", content: "<p>Tides</p>" } })).id;

    const oldFeedImport = await db.importJob.create({ data: { userId, source: "feed", status: "completed", completedAt: ago(40) } });
    const recentFeedImport = await db.importJob.create({ data: { userId, source: "feed", status: "completed", completedAt: ago(5) } });
    const oldReaderImport = await db.importJob.create({ data: { userId, source: "pocket", status: "completed", completedAt: ago(400) } });
    const waitingFeedImport = await db.importJob.create({ data: { userId, source: "feed", status: "pending", createdAt: ago(40) } });

    const failed = (updatedAt: Date) => db.aiArtifact.create({ data: { userId, entryId, kind: "faq", status: "failed", error: "Failed", updatedAt } });
    const oldFailed = await failed(ago(40));
    const recentFailed = await failed(ago(5));
    const oldReady = await db.aiArtifact.create({ data: { userId, entryId, kind: "summary", status: "ready", updatedAt: ago(400) } });
    const queuedForListening = await failed(ago(40));
    await db.listenQueueItem.create({ data: { userId, artifactId: queuedForListening.id, position: 0 } });

    const plan = (voice: string, updatedAt: Date) => db.speechPlanCache.create({ data: { entryId, voice, model: "m", contentHash: "h", paragraphCount: 1, plan: Buffer.from([1]), updatedAt } });
    await plan("unread", ago(40));
    await plan("read", ago(2));

    const feed = await db.feedSubscription.create({ data: { userId, url: `https://example.com/${randomUUID()}.xml`, title: "Feed", tags: [] } });
    const quiet = await db.feedSubscription.create({ data: { userId, url: `https://example.com/${randomUUID()}.xml`, title: "Quiet", tags: [] } });
    const seen = (subscriptionId: string, count: number, createdAt: Date, prefix: string) => db.feedItem.createMany({ data: Array.from({ length: count }, (_, index) => ({ subscriptionId, key: `${prefix}-${index}`, url: `https://example.com/${prefix}/${index}`, createdAt })) });
    await seen(feed.id, 30, ago(200), "ancient");
    await seen(feed.id, maintenance.feedItemsKept - 10, ago(100), "old");
    await seen(feed.id, 20, ago(1), "new");
    await seen(quiet.id, 5, ago(300), "quiet");
    // A long feed answering "not modified" for months: everything it lists is still listed.
    const long = await db.feedSubscription.create({ data: { userId, url: `https://example.com/${randomUUID()}.xml`, title: "Long", tags: [] } });
    await seen(long.id, maintenance.feedItemsKept + 100, ago(100), "long");

    const preview = await maintenance.pruneExpiredRecords({ now, dryRun: true });
    expect(preview).toMatchObject({ feedImports: 1, failedArtifacts: 1, speechPlans: 1, feedItems: 30 });
    expect(await maintenance.pruneExpiredRecords({ now })).toMatchObject({ feedImports: 1, failedArtifacts: 1, speechPlans: 1, feedItems: 30 });

    expect((await db.importJob.findMany({ where: { userId }, select: { id: true } })).map(({ id }) => id).sort())
      .toEqual([recentFeedImport.id, oldReaderImport.id, waitingFeedImport.id].sort());
    expect(await db.importJob.count({ where: { id: oldFeedImport.id } })).toBe(0);
    expect((await db.aiArtifact.findMany({ where: { userId }, select: { id: true } })).map(({ id }) => id).sort())
      .toEqual([recentFailed.id, oldReady.id, queuedForListening.id].sort());
    expect(await db.aiArtifact.count({ where: { id: oldFailed.id } })).toBe(0);
    expect((await db.speechPlanCache.findMany({ where: { entryId } })).map(({ voice }) => voice)).toEqual(["read"]);
    expect(await db.feedItem.count({ where: { subscriptionId: feed.id } })).toBe(maintenance.feedItemsKept + 10);
    expect(await db.feedItem.count({ where: { subscriptionId: feed.id, key: { startsWith: "ancient" } } })).toBe(0);
    expect(await db.feedItem.count({ where: { subscriptionId: quiet.id } })).toBe(5);
    expect(await db.feedItem.count({ where: { subscriptionId: long.id } })).toBe(maintenance.feedItemsKept + 100);
  });
});
