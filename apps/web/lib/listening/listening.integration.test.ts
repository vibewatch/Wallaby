import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("../..", import.meta.url).pathname;
const execute = promisify(execFile);
const voiceInstalled = existsSync(join(webRoot, "public", "tts", "paradee-8m-v1.3", "config.json"));
vi.setConfig({ testTimeout: 60_000 });

/** Route handlers authenticate whoever the test says is signed in. */
const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => session.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

let directory: string;
let previousUrl: string | undefined;
let db: typeof import("@/lib/db").db;
let queue: typeof import("@/lib/listening/queue");
let progress: typeof import("@/lib/listening/progress");
let plans: typeof import("@/lib/listening/speech-plans");
let warm: typeof import("@/lib/listening/warm");
let entitlements: typeof import("@/lib/billing/entitlements");
let availability: typeof import("@/lib/ai/availability");
let speechRoute: typeof import("@/app/api/entries/[id]/speech/route");
let artifactSpeechRoute: typeof import("@/app/api/ai/artifacts/[id]/speech/route");
let progressRoute: typeof import("@/app/api/entries/[id]/progress/route");
let queueRoute: typeof import("@/app/api/listen-queue/route");
let bulkRoute: typeof import("@/app/api/listen-queue/bulk/route");
let itemRoute: typeof import("@/app/api/listen-queue/[id]/route");
let preferencesRoute: typeof import("@/app/api/preferences/route");

async function newUser(plan?: "plus" | "pro") {
  const id = (await db.user.create({ data: { username: `listen-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  if (plan) await entitlements.grantPlan(id, plan);
  return id;
}

async function newEntry(userId: string, content = "<h2>Tides</h2><p>The moon pulls the sea.</p><p>Two tides a day.</p><p>Spring tides are higher.</p>", extra: Record<string, unknown> = {}) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/", title: "Tides", content, domainName: "example.com", ...extra } })).id;
}

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (url: string, method: string, body: unknown) => new Request(`http://wallaby.test${url}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = (url: string, headers: Record<string, string> = {}) => new Request(`http://wallaby.test${url}`, { headers });

beforeAll(async () => {
  directory = join(".test-runs", `listening-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "listening.db")}`;
  previousUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  // The voice's files are found from the app directory, as in the running server.
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(webRoot);
  db = (await import("@/lib/db")).db;
  queue = await import("@/lib/listening/queue");
  progress = await import("@/lib/listening/progress");
  plans = await import("@/lib/listening/speech-plans");
  warm = await import("@/lib/listening/warm");
  entitlements = await import("@/lib/billing/entitlements");
  availability = await import("@/lib/ai/availability");
  speechRoute = await import("@/app/api/entries/[id]/speech/route");
  artifactSpeechRoute = await import("@/app/api/ai/artifacts/[id]/speech/route");
  progressRoute = await import("@/app/api/entries/[id]/progress/route");
  queueRoute = await import("@/app/api/listen-queue/route");
  bulkRoute = await import("@/app/api/listen-queue/bulk/route");
  itemRoute = await import("@/app/api/listen-queue/[id]/route");
  preferencesRoute = await import("@/app/api/preferences/route");
  cwd.mockRestore();
  availability.setOnDeviceVoiceInstalled(voiceInstalled);
}, 60_000);

afterAll(async () => {
  availability?.setOnDeviceVoiceInstalled(null);
  await db?.$disconnect();
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  session.userId = null;
});

describe("listen queue", () => {
  it("adds, keeps one item per article, moves, removes, and clears", async () => {
    const userId = session.userId = await newUser();
    const [a, b, c] = [await newEntry(userId), await newEntry(userId), await newEntry(userId)];

    const first = await queueRoute.POST(json("/api/listen-queue", "POST", { entryId: a }));
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ position: 0, entry: { id: a, listenParagraph: null }, artifact: null });
    await queueRoute.POST(json("/api/listen-queue", "POST", { entryId: b }));
    const next = await queueRoute.POST(json("/api/listen-queue", "POST", { entryId: c, at: "next" }));
    expect(await next.json()).toMatchObject({ position: 0, entry: { id: c } });

    // Queued already: not duplicated, and "next" moves it to the front.
    const again = await queueRoute.POST(json("/api/listen-queue", "POST", { entryId: b }));
    expect(again.status).toBe(200);
    const front = await queueRoute.POST(json("/api/listen-queue", "POST", { entryId: b, at: "next" }));
    expect(front.status).toBe(200);
    const order = async () => ((await (await queueRoute.GET(get("/api/listen-queue"))).json()) as { items: { id: string; position: number; entry: { id: string } }[] }).items;
    expect((await order()).map((item) => item.entry.id)).toEqual([b, c, a]);
    expect((await order()).map((item) => item.position)).toEqual([0, 1, 2]);

    const itemB = (await order())[0]!.id;
    const moved = await itemRoute.PATCH(json(`/api/listen-queue/${itemB}`, "PATCH", { index: 2 }), context(itemB));
    expect(((await moved.json()) as { items: { entry: { id: string } }[] }).items.map((item) => item.entry.id)).toEqual([c, a, b]);
    // Moves past the end land at the end.
    const itemC = (await order())[0]!.id;
    await itemRoute.PATCH(json(`/api/listen-queue/${itemC}`, "PATCH", { index: 99 }), context(itemC));
    expect((await order()).map((item) => item.entry.id)).toEqual([a, b, c]);

    expect((await itemRoute.DELETE(get(`/api/listen-queue/${itemC}`), context(itemC))).status).toBe(204);
    expect((await itemRoute.DELETE(get(`/api/listen-queue/${itemC}`), context(itemC))).status).toBe(404);
    expect((await queueRoute.DELETE(get("/api/listen-queue"))).status).toBe(204);
    expect(await order()).toEqual([]);
  });

  it("renumbers when repeated moves use up the gap", async () => {
    const userId = await newUser();
    const ids = [await newEntry(userId), await newEntry(userId), await newEntry(userId)];
    for (const entryId of ids) await queue.addToQueue(userId, { entryId });
    // Moving the last item between the first two halves the gap each time, until it is gone.
    for (let round = 0; round < 14; round++) {
      const items = await queue.listQueue(userId);
      await queue.moveQueueItem(userId, items[2]!.id, 1);
    }
    const items = await queue.listQueue(userId);
    expect(new Set(items.map((item) => item.entry!.id))).toEqual(new Set(ids));
    const positions = await db.listenQueueItem.findMany({ where: { userId }, orderBy: { position: "asc" }, select: { position: true } });
    expect(new Set(positions.map((row) => row.position)).size).toBe(3);
  });

  it("keeps readers' queues apart and validates what is added", async () => {
    const owner = await newUser();
    const other = session.userId = await newUser();
    const entryId = await newEntry(owner);
    expect((await queueRoute.POST(json("/api/listen-queue", "POST", { entryId }))).status).toBe(404);
    expect((await queueRoute.POST(json("/api/listen-queue", "POST", {}))).status).toBe(400);
    const { item } = await queue.addToQueue(owner, { entryId });
    expect((await itemRoute.DELETE(get(`/api/listen-queue/${item.id}`), context(item.id))).status).toBe(404);
    expect((await itemRoute.PATCH(json(`/api/listen-queue/${item.id}`, "PATCH", { index: 0 }), context(item.id))).status).toBe(404);
    expect(await queue.listQueue(other)).toEqual([]);

    const summary = await db.aiArtifact.create({ data: { userId: owner, entryId, kind: "summary", status: "ready" } });
    await expect(queue.addToQueue(owner, { artifactId: summary.id })).rejects.toThrow("Only audio overviews");
  });

  it("goes when its article or audio overview is deleted", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const artifact = await db.aiArtifact.create({ data: { userId, entryId, kind: "audio_overview", status: "ready", content: { segments: [] } } });
    await queue.addToQueue(userId, { entryId });
    const added = await queue.addToQueue(userId, { artifactId: artifact.id });
    expect(added.item).toMatchObject({ entry: null, artifact: { id: artifact.id, kind: "audio_overview" } });
    await db.aiArtifact.delete({ where: { id: artifact.id } });
    expect(await queue.listQueue(userId)).toHaveLength(1);
    await db.entry.delete({ where: { id: entryId } });
    expect(await queue.listQueue(userId)).toEqual([]);
  });

  it("adds unread articles in bulk, up to the limit, without repeats", async () => {
    const userId = session.userId = await newUser();
    const tag = await db.tag.create({ data: { userId, label: "Science", slug: "science" } });
    for (let index = 0; index < 5; index++) await newEntry(userId, undefined, { createdAt: new Date(Date.UTC(2026, 0, index + 1)) });
    await newEntry(userId, undefined, { archived: true });
    const tagged = await newEntry(userId, undefined, { tags: { connect: { id: tag.id } } });

    const byTag = await bulkRoute.POST(json("/api/listen-queue/bulk", "POST", { view: "unread", tag: "science" }));
    expect(await byTag.json()).toMatchObject({ added: 1, items: [{ entry: { id: tagged } }] });
    const some = await (await bulkRoute.POST(json("/api/listen-queue/bulk", "POST", { view: "unread", limit: 3 }))).json() as { added: number; items: unknown[] };
    expect(some.added).toBe(3);
    expect(some.items).toHaveLength(4);
    const rest = await (await bulkRoute.POST(json("/api/listen-queue/bulk", "POST", { view: "unread" }))).json() as { added: number; items: unknown[] };
    expect(rest).toMatchObject({ added: 2 });
    expect(rest.items).toHaveLength(6);

    expect((await bulkRoute.POST(json("/api/listen-queue/bulk", "POST", { view: "unread", limit: 101 }))).status).toBe(400);
    expect((await bulkRoute.POST(json("/api/listen-queue/bulk", "POST", { view: "starred" }))).status).toBe(400);
    expect(queue.maximumBulk).toBe(100);
  });
});

describe("listening progress", () => {
  it("stores the paragraph as given and moves reading progress forward only", async () => {
    const userId = session.userId = await newUser();
    const entryId = await newEntry(userId, "<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>");
    const report = async (body: unknown) => progressRoute.POST(json(`/api/entries/${entryId}/progress`, "POST", body), context(entryId));

    const second = await report({ paragraph: 2 });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ readingProgress: 0.5, listenParagraph: 2, listenedAt: expect.any(String) });
    // Going back keeps the paragraph but not the progress.
    expect(await (await report({ paragraph: 1 })).json()).toMatchObject({ readingProgress: 0.5, listenParagraph: 1 });
    // Scroll progress still works, and wins only when further along.
    expect(await (await report({ progress: 0.8 })).json()).toMatchObject({ readingProgress: 0.8, listenParagraph: 1 });
    expect(await (await report({ progress: 0.3, paragraph: 3 })).json()).toMatchObject({ readingProgress: 0.8, listenParagraph: 3 });
    // The end of the article finishes it, and may archive it.
    expect(await (await report({ paragraph: 4, archive: true })).json()).toMatchObject({ readingProgress: 1, archived: true, listenParagraph: 4 });
    // An explicit reset still clears reading progress.
    expect(await (await report({ progress: 0 })).json()).toMatchObject({ readingProgress: 0 });

    expect((await report({})).status).toBe(400);
    expect((await report({ paragraph: -1 })).status).toBe(400);
    expect((await report({ paragraph: 1.5 })).status).toBe(400);
    session.userId = await newUser();
    expect((await report({ paragraph: 1 })).status).toBe(404);
  });

  it("works out the fraction from the paragraph count", () => {
    expect(progress.paragraphProgress(0, 10)).toBe(0);
    expect(progress.paragraphProgress(3, 12)).toBe(0.25);
    expect(progress.paragraphProgress(40, 12)).toBe(1);
    expect(progress.paragraphProgress(3, 0)).toBe(0);
  });
});

describe("preferences", () => {
  it("reads defaults and changes any subset", async () => {
    session.userId = await newUser();
    const initial = await (await preferencesRoute.GET(get("/api/preferences"))).json();
    expect(initial).toEqual({
      autoArchiveListened: false,
      briefing: { enabled: false, time: "07:00", timezone: "UTC", source: { kind: "recent" }, length: 10 },
      keyboardShortcuts: true,
      review: { enabled: true, perDay: 5, inBriefing: false },
      translationLanguage: "zh-CN",
      usageMetrics: true,
    });
    const changed = await preferencesRoute.PATCH(json("/api/preferences", "PATCH", { briefing: { enabled: true, time: "06:30", timezone: "Asia/Shanghai" } }));
    expect(await changed.json()).toMatchObject({ autoArchiveListened: false, briefing: { enabled: true, time: "06:30", timezone: "Asia/Shanghai", source: { kind: "recent" }, length: 10 } });
    const archive = await preferencesRoute.PATCH(json("/api/preferences", "PATCH", { autoArchiveListened: true, briefing: { source: { kind: "tag", tag: "news", limit: 5 }, length: 15 } }));
    expect(await archive.json()).toMatchObject({ autoArchiveListened: true, briefing: { enabled: true, time: "06:30", source: { kind: "tag", tag: "news", limit: 5 }, length: 15 } });
    const keys = await preferencesRoute.PATCH(json("/api/preferences", "PATCH", { keyboardShortcuts: false }));
    expect(await keys.json()).toMatchObject({ keyboardShortcuts: false, autoArchiveListened: true });

    for (const body of [{ briefing: { time: "25:00" } }, { briefing: { timezone: "Mars/Olympus" } }, { briefing: { length: 7 } }, { briefing: { source: { kind: "tag" } } }, { keyboardShortcuts: "off" }, { unknown: true }]) {
      expect((await preferencesRoute.PATCH(json("/api/preferences", "PATCH", body))).status).toBe(400);
    }
  });
});

describe.skipIf(!voiceInstalled)("speech plan cache", () => {
  const article = (count: number, word = "tide") => Array.from({ length: count }, (_, index) => `<p>Paragraph ${index + 1}: the ${word} turns and the sea comes in again.</p>`).join("");

  it("plans once, answers again from memory or the database, and tags the response", async () => {
    const userId = session.userId = await newUser("plus");
    const entryId = await newEntry(userId, article(6));
    const request = (query: string, headers: Record<string, string> = {}) => speechRoute.GET(get(`/api/entries/${entryId}/speech?${query}`, headers), context(entryId));

    const first = await request("from=0&count=2");
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(await first.json()).toMatchObject({ paragraphCount: 6, from: 0, paragraphs: [{ index: 0 }, { index: 1 }] });

    // A client that has this page already gets an empty 304.
    const unchanged = await request("from=0&count=2", { "if-none-match": etag });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    expect((await request("from=2&count=2", { "if-none-match": etag })).status).toBe(200);
    expect((await request("from=0&count=2&voice=bm_fable", { "if-none-match": etag })).status).toBe(200);

    // The pages planned so far are stored for the article's text, voice, and model.
    const row = await db.speechPlanCache.findUniqueOrThrow({ where: { entryId_voice_model: { entryId, voice: "af_heart", model: plans.speechModel } } });
    expect(row.paragraphCount).toBe(6);
    const text = plans.articleText(article(6));
    expect(row.contentHash).toBe(text.contentHash);

    const config = await plans.speechPlanner("en");
    const voice = { id: "af_heart", index: 0 };
    const started = performance.now();
    const hit = await plans.planEntryParagraphs(entryId, text, config, voice, { from: 0, count: 4 });
    expect(hit.source).toBe("memory");
    expect(performance.now() - started).toBeLessThan(50);
    // After a restart the database answers; only paragraphs never asked for are planned.
    plans.clearSpeechPlanMemory();
    expect((await plans.planEntryParagraphs(entryId, plans.articleText(article(6)), config, voice, { from: 0, count: 4 })).source).toBe("database");
    expect((await plans.planEntryParagraphs(entryId, plans.articleText(article(6)), config, voice, { from: 0, count: 6 })).source).toBe("planned");

    const all = await request("all=1");
    expect(all.status).toBe(200);
    expect(all.headers.get("etag")).not.toBe(etag);
    expect(((await all.json()) as { paragraphs: unknown[]; from: number })).toMatchObject({ from: 0, paragraphs: expect.any(Array) });
    expect((await request("all=1", { "if-none-match": all.headers.get("etag")! })).status).toBe(304);
  });

  it("makes a new plan when the article's text changes, and goes with the entry", async () => {
    const userId = session.userId = await newUser("plus");
    const entryId = await newEntry(userId, article(2));
    const first = await speechRoute.GET(get(`/api/entries/${entryId}/speech`), context(entryId));
    const before = await first.json() as { paragraphs: { text: string }[] };
    await db.entry.update({ where: { id: entryId }, data: { content: article(3, "moon") } });
    const refetched = await speechRoute.GET(get(`/api/entries/${entryId}/speech`, { "if-none-match": first.headers.get("etag")! }), context(entryId));
    expect(refetched.status).toBe(200);
    const after = await refetched.json() as { paragraphCount: number; paragraphs: { text: string }[] };
    expect(after.paragraphCount).toBe(3);
    expect(after.paragraphs[0]!.text).not.toBe(before.paragraphs[0]!.text);
    expect(after.paragraphs[0]!.text).toContain("moon");
    expect(await db.speechPlanCache.count({ where: { entryId } })).toBe(1);

    await db.entry.delete({ where: { id: entryId } });
    expect(await db.speechPlanCache.count({ where: { entryId } })).toBe(0);
  });

  it("plans a Chinese article for the Chinese model, names its files, and refuses other languages", async () => {
    const userId = session.userId = await newUser("plus");
    const entryId = await newEntry(userId, "<p>你好，世界！我有3本书。</p><p>银行还要开门。</p>", { language: "zh-CN" });
    const response = await speechRoute.GET(get(`/api/entries/${entryId}/speech?voice=bm_fable,zm_010`), context(entryId));
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown> & { paragraphs: { chunks: { inputs: number[][] }[] }[] };
    expect(body).toMatchObject({
      language: "zh",
      model: "kokoro-82m-v1.1-zh-int8",
      voice: { id: "zm_010", index: 4 },
      sampleRate: 24_000,
      paragraphCount: 2,
      download: {
        model: { url: "/api/speech-models/kokoro-82m-v1.1-zh-int8/model.onnx", sha256: expect.stringMatching(/^[0-9a-f]{64}$/), bytes: 127_356_504 },
        voice: { url: "/api/speech-models/kokoro-82m-v1.1-zh-int8/voices/zm_010.bin", bytes: 522_240 },
      },
    });
    expect(body.paragraphs[0]!.chunks[0]!.inputs[0]!.slice(0, 4)).toEqual([0, 73, 127, 172]);
    expect(await db.speechPlanCache.count({ where: { entryId, model: "kokoro-82m-v1.1-zh-int8" } })).toBe(1);

    const french = await newEntry(userId, "<p>Bonjour.</p>", { language: "fr" });
    const refused = await speechRoute.GET(get(`/api/entries/${french}/speech`), context(french));
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ error: { code: "unsupported_language" } });
  });

  it("refuses a whole plan over 2 MB so the client pages instead", async () => {
    const userId = session.userId = await newUser("plus");
    const entryId = await newEntry(userId, article(4));
    const whole = await speechRoute.GET(get(`/api/entries/${entryId}/speech?all=1`), context(entryId));
    const size = (await whole.text()).length;
    // Planning a real 2 MB article takes minutes, so the limit is lowered to just under this one.
    plans.setMaximumPlanBytes(size - 1);
    try {
      const response = await speechRoute.GET(get(`/api/entries/${entryId}/speech?all=1`), context(entryId));
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ error: { code: "plan_too_large" } });
      expect((await speechRoute.GET(get(`/api/entries/${entryId}/speech?from=0&count=2`), context(entryId))).status).toBe(200);
    } finally {
      plans.setMaximumPlanBytes(null);
    }
  });

  it("is made ahead of time for queued articles", async () => {
    const userId = await newUser("plus");
    const entryId = await newEntry(userId, article(3));
    const free = await newUser();
    const freeEntry = await newEntry(free, article(2));
    await queue.addToQueue(userId, { entryId });
    await queue.addToQueue(free, { entryId: freeEntry });
    expect(await warm.warmQueuedPlans(50)).toBeGreaterThanOrEqual(1);
    expect(await db.speechPlanCache.count({ where: { entryId } })).toBe(1);
    // Only readers with the natural voice get plans, and nothing is warmed twice.
    expect(await db.speechPlanCache.count({ where: { entryId: freeEntry } })).toBe(0);
    expect(await db.listenQueueItem.count({ where: { warmedAt: null } })).toBe(0);
    expect(await warm.warmQueuedPlans()).toBe(0);
  });

  it("gives an audio overview's turns their speakers' voices, for its owner only", async () => {
    const owner = session.userId = await newUser("pro");
    const entryId = await newEntry(owner);
    const segments = [{ speaker: "host", text: "Why are there two tides?" }, { speaker: "guest", text: "Because the moon pulls the sea." }];
    const artifact = await db.aiArtifact.create({ data: { userId: owner, entryId, kind: "audio_overview", status: "ready", content: { segments } } });
    const response = await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${artifact.id}/speech`), context(artifact.id));
    expect(response.status).toBe(200);
    const plan = await response.json() as { voices: Record<string, { id: string }>; turns: { index: number; speaker: string; voice: { id: string }; paragraph: { text: string } }[] };
    expect(plan).toMatchObject({ artifactId: artifact.id, model: "paradee-8m-v1.3", sampleRate: 24_000, voices: { host: { id: "af_heart" }, guest: { id: "bm_fable" } } });
    expect(plan.turns.map((turn) => [turn.index, turn.speaker, turn.voice.id, turn.paragraph.text])).toEqual([
      [0, "host", "af_heart", segments[0]!.text],
      [1, "guest", "bm_fable", segments[1]!.text],
    ]);
    expect((await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${artifact.id}/speech`, { "if-none-match": response.headers.get("etag")! }), context(artifact.id))).status).toBe(304);

    const summary = await db.aiArtifact.create({ data: { userId: owner, entryId, kind: "summary", status: "ready", content: {} } });
    expect((await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${summary.id}/speech`), context(summary.id))).status).toBe(400);
    const pending = await db.aiArtifact.create({ data: { userId: owner, entryId, kind: "audio_overview", status: "running" } });
    expect((await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${pending.id}/speech`), context(pending.id))).status).toBe(409);

    session.userId = await newUser("pro");
    expect((await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${artifact.id}/speech`), context(artifact.id))).status).toBe(404);
    // Without the natural voice in the plan, the plan is refused like an article's.
    session.userId = owner;
    await entitlements.grantPlan(owner, "free");
    const refused = await artifactSpeechRoute.GET(get(`/api/ai/artifacts/${artifact.id}/speech`), context(artifact.id));
    expect(refused.status).toBe(402);
    expect(await refused.json()).toMatchObject({ error: { code: "plan_required" } });
  });
});
