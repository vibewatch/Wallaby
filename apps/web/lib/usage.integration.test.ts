import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

const signedIn = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => signedIn.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let db: typeof import("@/lib/db").db;
let usage: typeof import("@/lib/usage");
let report: typeof import("@/lib/usage-report");
let maintenance: typeof import("@/lib/maintenance");
let entitlements: typeof import("@/lib/billing/entitlements");
let usageRoute: typeof import("@/app/api/usage/route");
let preferencesRoute: typeof import("@/app/api/preferences/route");

const day = 24 * 60 * 60 * 1_000;

async function newUser(preference: { usageMetrics?: boolean } = {}) {
  return (await db.user.create({ data: { username: `usage-${randomUUID().slice(0, 8)}`, preference: { create: preference } } })).id;
}

async function newEntry(userId: string) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/a", title: "Secret title", content: "<p>Secret text</p>" } })).id;
}

function postUsage(body: unknown) {
  return usageRoute.POST(new Request("https://read.example/api/usage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}

beforeAll(async () => {
  directory = join(".test-runs", `usage-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "usage.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  usage = await import("@/lib/usage");
  report = await import("@/lib/usage-report");
  maintenance = await import("@/lib/maintenance");
  entitlements = await import("@/lib/billing/entitlements");
  usageRoute = await import("@/app/api/usage/route");
  preferencesRoute = await import("@/app/api/preferences/route");
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  await db.usageEvent.deleteMany();
  await db.usageDay.deleteMany();
});

describe("recording", () => {
  it("records app events without any article content", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    const response = await postUsage({ events: [
      { kind: "listen_seconds", entryId, value: 42.5 },
      { kind: "listen_completed", entryId },
      { kind: "opened", entryId },
      { kind: "studio_feature_used", feature: "summary" },
    ] });
    expect(response.status).toBe(204);
    const events = await db.usageEvent.findMany({ where: { userId: signedIn.userId }, orderBy: { kind: "asc" } });
    expect(events.map(({ kind, entryId: entry, feature, value }) => ({ kind, entry, feature, value }))).toEqual([
      { kind: "listen_completed", entry: entryId, feature: null, value: 1 },
      { kind: "listen_seconds", entry: entryId, feature: null, value: 42.5 },
      { kind: "opened", entry: entryId, feature: null, value: 1 },
      { kind: "studio_feature_used", entry: null, feature: "summary", value: 1 },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|example\.com/);
  });

  it("validates the batch and drops entries that are not the reader's", async () => {
    signedIn.userId = await newUser();
    const someoneElse = await newEntry(await newUser());
    expect((await postUsage({ events: [] })).status).toBe(400);
    expect((await postUsage({ events: Array.from({ length: 51 }, () => ({ kind: "opened" })) })).status).toBe(400);
    expect((await postUsage({ events: [{ kind: "upgraded" }] })).status).toBe(400);
    expect((await postUsage({ events: [{ kind: "opened", title: "no" }] })).status).toBe(400);
    expect((await postUsage({ events: [{ kind: "listen_seconds", entryId: someoneElse, value: 30 }, { kind: "opened", entryId: someoneElse }] })).status).toBe(204);
    expect(await db.usageEvent.count({ where: { userId: signedIn.userId } })).toBe(0);
  });

  it("counts a reopened article once per half hour and a save once", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const now = new Date();
    await usage.recordUsage(userId, [{ kind: "opened", entryId }, { kind: "opened", entryId }, { kind: "saved", entryId }], now);
    await usage.recordUsage(userId, [{ kind: "opened", entryId }, { kind: "saved", entryId }], new Date(now.getTime() + 10 * 60 * 1_000));
    await usage.recordUsage(userId, [{ kind: "opened", entryId }], new Date(now.getTime() + 31 * 60 * 1_000));
    expect(await db.usageEvent.count({ where: { userId, kind: "opened" } })).toBe(2);
    expect(await db.usageEvent.count({ where: { userId, kind: "saved" } })).toBe(1);
  });

  it("stops recording, and deletes what was recorded, when the reader opts out", async () => {
    signedIn.userId = await newUser();
    const entryId = await newEntry(signedIn.userId);
    await postUsage({ events: [{ kind: "opened", entryId }] });
    expect(await (await preferencesRoute.GET(new Request("https://read.example/api/preferences"))).json()).toMatchObject({ usageMetrics: true });

    const patched = await preferencesRoute.PATCH(new Request("https://read.example/api/preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ usageMetrics: false }) }));
    expect(await patched.json()).toMatchObject({ usageMetrics: false });
    expect(await db.usageEvent.count({ where: { userId: signedIn.userId } })).toBe(0);

    expect((await postUsage({ events: [{ kind: "listen_seconds", entryId, value: 60 }] })).status).toBe(204);
    await usage.recordUsageEvent(signedIn.userId, "saved", { entryId });
    await entitlements.chargeCredits(signedIn.userId, "summary", 1);
    expect(await db.usageEvent.count({ where: { userId: signedIn.userId } })).toBe(0);
  });

  it("labels an upgrade with the last Studio feature the reader tried", async () => {
    const userId = await newUser();
    const tick = () => new Promise((settle) => setTimeout(settle, 5));
    await expect(entitlements.assertEntitled(userId, "audio_overview", 5)).rejects.toThrow();
    await tick();
    await expect(entitlements.assertEntitled(userId, "summary", 1)).rejects.toThrow();
    await tick();
    await entitlements.grantPlan(userId, "plus");
    await tick();
    await entitlements.grantPlan(userId, "pro"); // Already paying: not another upgrade.
    const events = await db.usageEvent.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
    expect(events.map(({ kind, feature, value }) => [kind, feature, value])).toEqual([
      ["studio_feature_used", "audio_overview", 0],
      ["studio_feature_used", "summary", 0],
      ["upgraded", "summary", 1],
    ]);
  });
});

describe("aggregation and retention", () => {
  it("adds up days and reports weekly trends", async () => {
    const now = new Date("2026-12-16T12:00:00Z"); // A Wednesday.
    const [reader, listener] = [await newUser(), await newUser()];
    const [first, second, third] = [await newEntry(reader), await newEntry(reader), await newEntry(listener)];
    const at = (iso: string) => new Date(iso);
    const events = [
      { userId: reader, kind: "saved", entryId: first, createdAt: at("2026-12-07T09:00:00Z") },
      { userId: reader, kind: "opened", entryId: first, createdAt: at("2026-12-09T09:00:00Z") },
      { userId: reader, kind: "saved", entryId: second, createdAt: at("2026-12-08T09:00:00Z") },
      { userId: reader, kind: "opened", entryId: second, createdAt: at("2026-12-15T10:00:00Z") }, // Too late.
      { userId: listener, kind: "listen_seconds", entryId: third, value: 600, createdAt: at("2026-12-08T20:00:00Z") },
      { userId: listener, kind: "listen_seconds", entryId: third, value: 300, createdAt: at("2026-12-08T20:10:00Z") },
      { userId: listener, kind: "listen_completed", entryId: third, createdAt: at("2026-12-08T20:15:00Z") },
      { userId: reader, kind: "listen_seconds", entryId: first, value: 120, createdAt: at("2026-12-15T08:00:00Z") },
      { userId: reader, kind: "briefing_ready", createdAt: at("2026-12-14T06:00:00Z") },
      { userId: listener, kind: "briefing_ready", createdAt: at("2026-12-14T06:00:00Z") },
      { userId: listener, kind: "briefing_opened", createdAt: at("2026-12-14T07:00:00Z") },
      { userId: listener, kind: "upgraded", feature: "ask", createdAt: at("2026-12-15T07:00:00Z") },
    ];
    await db.usageEvent.createMany({ data: events });

    expect(await report.aggregateUsage({ now })).toBe(10); // 7 Dec through 16 Dec.
    expect(await db.usageDay.findUnique({ where: { day_kind_feature: { day: "2026-12-08", kind: "listen_seconds", feature: "" } } })).toMatchObject({ events: 2, users: 1, entries: 1, value: 900 });
    // Running again changes nothing.
    const rows = await db.usageDay.findMany({ orderBy: [{ day: "asc" }, { kind: "asc" }] });
    await report.aggregateUsage({ now });
    expect(await db.usageDay.findMany({ orderBy: [{ day: "asc" }, { kind: "asc" }] })).toEqual(rows);

    const { weeks, upgradeFeatures } = await report.usageReport({ now, weeks: 2 });
    expect(weeks).toEqual([
      { week: "2026-12-07", listeningMinutes: 15, completionRate: 1, saves: 2, savesUsedRate: 0.5, briefingOpenRate: null, upgrades: 0 },
      { week: "2026-12-14", listeningMinutes: 2, completionRate: 0, saves: 0, savesUsedRate: null, briefingOpenRate: 0.5, upgrades: 1 },
    ]);
    expect(upgradeFeatures).toEqual([{ feature: "ask", upgrades: 1 }]);
  });

  it("keeps raw events 90 days and the daily totals after them", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const now = new Date("2026-12-16T12:00:00Z");
    await db.usageEvent.createMany({ data: [
      { userId, kind: "listen_seconds", entryId, value: 120, createdAt: new Date(now.getTime() - 89 * day) },
      { userId, kind: "listen_seconds", entryId, value: 60, createdAt: new Date(now.getTime() - 2 * day) },
    ] });
    await report.aggregateUsage({ now: new Date(now.getTime() - 88 * day) });

    expect(await maintenance.pruneExpiredRecords({ now, dryRun: true })).toMatchObject({ usageEvents: 0 });
    const later = new Date(now.getTime() + 2 * day);
    expect(await maintenance.pruneExpiredRecords({ now: later, dryRun: true })).toMatchObject({ usageEvents: 1 });
    expect(await maintenance.pruneExpiredRecords({ now: later })).toMatchObject({ usageEvents: 1 });
    expect(await db.usageEvent.count({ where: { userId } })).toBe(1);
    // The pruned day keeps its totals, and the recent day was added before pruning.
    const days = await db.usageDay.findMany({ where: { kind: "listen_seconds" }, orderBy: { day: "asc" } });
    expect(days.map(({ day: date, value }) => [date, value])).toEqual([["2026-09-18", 120], ["2026-12-14", 60]]);
    await report.aggregateUsage({ now: new Date(later.getTime() + 30 * day) });
    expect(await db.usageDay.count({ where: { day: "2026-09-18" } })).toBe(1);
  });
});
