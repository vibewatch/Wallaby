import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => session.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let db: typeof import("@/lib/db").db;
let review: typeof import("@/lib/review");
let listRoute: typeof import("@/app/api/review/route");
let answerRoute: typeof import("@/app/api/review/[id]/route");
let preferencesRoute: typeof import("@/app/api/preferences/route");

const day = 86_400_000;

beforeAll(async () => {
  directory = join(".test-runs", `review-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "review.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  review = await import("@/lib/review");
  listRoute = await import("@/app/api/review/route");
  answerRoute = await import("@/app/api/review/[id]/route");
  preferencesRoute = await import("@/app/api/preferences/route");
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function reader() {
  return (await db.user.create({ data: { username: `review-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
}

async function highlight(userId: string, quote: string, ageDays: number, extra: Record<string, unknown> = {}) {
  const entry = await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, givenUrl: "https://example.com/", urlHash: randomUUID(), title: `About ${quote}`, domainName: "example.com", content: `<p>Intro.</p><p>${quote}</p>` } });
  return db.annotation.create({ data: { userId, entryId: entry.id, quote, text: "", ranges: [], anchors: [{ paragraph: 1, start: 0, end: quote.length }], createdAt: new Date(Date.now() - ageDays * day), ...extra } });
}

const post = (id: string, body: unknown) => answerRoute.POST(new Request(`http://localhost/api/review/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

describe("the review schedule", () => {
  it("climbs the ladder when remembered and starts over when not", () => {
    const now = new Date("2026-12-14T08:00:00Z");
    const steps: number[] = [];
    let interval = 0;
    for (let index = 0; index < 6; index++) {
      interval = review.nextReview(interval, "remembered", now).reviewInterval;
      steps.push(interval);
    }
    expect(steps).toEqual([3, 7, 21, 60, 60, 60]);
    expect(review.nextReview(21, "again", now)).toEqual({ reviewInterval: 1, reviewDueAt: new Date("2026-12-15T08:00:00Z") });
    expect(review.nextReview(1, "remembered", now).reviewDueAt).toEqual(new Date("2026-12-17T08:00:00Z"));
  });
});

describe("the day's review", () => {
  it("brings back highlights a week old, oldest due first, with where to open them", async () => {
    const userId = await reader();
    session.userId = userId;
    await highlight(userId, "Too new", 3);
    const older = await highlight(userId, "Older", 30);
    const week = await highlight(userId, "A week old", 8);
    await highlight(userId, "Scheduled later", 30, { reviewDueAt: new Date(Date.now() + day), reviewInterval: 3 });
    const overdue = await highlight(userId, "Overdue", 2, { reviewDueAt: new Date(Date.now() - 40 * day), reviewInterval: 1 });
    await highlight(userId, "", 30);
    const response = await listRoute.GET(new Request("http://localhost/api/review"));
    const body = await response.json();
    expect(body).toMatchObject({ enabled: true, perDay: 5, reviewed: 0 });
    expect(body.items.map((item: { annotation: { id: string } }) => item.annotation.id)).toEqual([overdue.id, older.id, week.id]);
    expect(body.items[1]).toMatchObject({ annotation: { quote: "Older", reviewInterval: 0 }, entry: { title: "About Older", domain: "example.com" }, paragraph: 1 });
  });

  it("schedules each answer and holds the day to the reader's number", async () => {
    const userId = await reader();
    session.userId = userId;
    await db.userPreference.update({ where: { userId }, data: { reviewPerDay: 2 } });
    const highlights = await Promise.all(["One", "Two", "Three"].map((quote, index) => highlight(userId, quote, 30 - index)));
    let body = await (await listRoute.GET(new Request("http://localhost/api/review"))).json();
    expect(body.items).toHaveLength(2);

    const remembered = await post(highlights[0].id, { result: "remembered" });
    expect(remembered.status).toBe(200);
    expect(await remembered.json()).toMatchObject({ id: highlights[0].id, reviewInterval: 3 });
    const stored = await db.annotation.findUniqueOrThrow({ where: { id: highlights[0].id } });
    expect(stored.reviewDueAt!.getTime() - Date.now()).toBeGreaterThan(2.9 * day);
    expect((await (await post(highlights[1].id, { result: "again" })).json()).reviewInterval).toBe(1);

    body = await (await listRoute.GET(new Request("http://localhost/api/review"))).json();
    expect(body).toMatchObject({ reviewed: 2, items: [] });
    expect((await post(highlights[2].id, { result: "maybe" })).status).toBe(400);
  });

  it("answers only for the reader's own highlights", async () => {
    const owner = await reader();
    const other = await highlight(owner, "Private", 30);
    session.userId = await reader();
    expect((await post(other.id, { result: "remembered" })).status).toBe(404);
    session.userId = null;
    expect((await listRoute.GET(new Request("http://localhost/api/review"))).status).toBe(401);
  });

  it("is off when the reader turns it off in the preferences", async () => {
    const userId = await reader();
    session.userId = userId;
    await highlight(userId, "Hidden", 30);
    const patch = await preferencesRoute.PATCH(new Request("http://localhost/api/preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ review: { enabled: false } }) }));
    expect((await patch.json()).review).toEqual({ enabled: false, perDay: 5, inBriefing: false });
    expect(await (await listRoute.GET(new Request("http://localhost/api/review"))).json()).toMatchObject({ enabled: false, items: [] });
    const invalid = await preferencesRoute.PATCH(new Request("http://localhost/api/preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ review: { perDay: 50 } }) }));
    expect(invalid.status).toBe(400);
  });
});
