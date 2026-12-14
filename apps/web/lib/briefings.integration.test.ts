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

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", () => ({
  authenticateApiRequest: async () => session.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let briefings: typeof import("@/lib/briefings");
let settings: typeof import("@/lib/briefing-settings");
let entitlements: typeof import("@/lib/billing/entitlements");
let llm: typeof import("@/lib/ai/llm");
let availability: typeof import("@/lib/ai/availability");
let queue: typeof import("@/lib/listening/queue");
let latestRoute: typeof import("@/app/api/briefings/latest/route");

/** A stand-in Claude that writes the next queued script, or fails with a queued error. */
const replies: unknown[] = [];
const requests: unknown[] = [];
const fakeClaude = {
  beta: {
    messages: {
      parse: async (body: unknown) => {
        requests.push(body);
        const next = replies.shift();
        if (next instanceof Error) throw next;
        return { stop_reason: "end_turn", parsed_output: next, usage: { input_tokens: 100, output_tokens: 20 } };
      },
    },
  },
};
const script = { title: "Your morning", segments: [{ speaker: "host", text: "Good morning. Two stories today." }, { speaker: "guest", text: "The tides, and the moon." }] };

// 06:30 in Shanghai on 14 December is 22:30 UTC on the 13th.
const shanghaiMorning = new Date("2026-12-13T22:31:00Z");

async function newUser(plan: "plus" | "pro" | null = "pro", preference: Record<string, unknown> = {}) {
  const id = (await db.user.create({
    data: {
      username: `brief-${randomUUID().slice(0, 8)}`,
      preference: { create: { briefingEnabled: true, briefingTime: "06:30", briefingTimezone: "Asia/Shanghai", briefingLength: 5, ...preference } },
    },
  })).id;
  if (plan) await entitlements.grantPlan(id, plan);
  return id;
}

async function newEntry(userId: string, extra: Record<string, unknown> = {}, content = "<p>The moon pulls the sea.</p><p>Two tides a day.</p>") {
  return (await db.entry.create({
    data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/", title: `Story ${randomUUID().slice(0, 4)}`, content, createdAt: new Date("2026-12-13T12:00:00Z"), ...extra },
  })).id;
}

async function credits(userId: string) {
  return (await entitlements.planState(userId, shanghaiMorning)).creditsUsed;
}

beforeAll(async () => {
  directory = join(".test-runs", `briefings-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "briefings.db")}`;
  for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY: "test-key", DATABASE_URL: databaseUrl })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  briefings = await import("@/lib/briefings");
  settings = await import("@/lib/briefing-settings");
  entitlements = await import("@/lib/billing/entitlements");
  llm = await import("@/lib/ai/llm");
  availability = await import("@/lib/ai/availability");
  queue = await import("@/lib/listening/queue");
  latestRoute = await import("@/app/api/briefings/latest/route");
  const { AnthropicTextProvider } = await import("@/lib/ai/providers/anthropic");
  llm.setTextProvider(new AnthropicTextProvider(fakeClaude as never, "claude-opus-5-5"));
  availability.setOnDeviceVoiceInstalled(true);
}, 60_000);

afterAll(async () => {
  llm?.setTextProvider(null);
  availability?.setOnDeviceVoiceInstalled(null);
  await db?.$disconnect();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(async () => {
  replies.length = 0;
  requests.length = 0;
  session.userId = null;
  // Each test schedules only its own readers.
  await db.userPreference.updateMany({ data: { briefingEnabled: false } });
});

describe("highlights in the briefing", () => {
  it("closes with an old highlight only when the reader asked for it, at no extra charge", async () => {
    for (const inBriefing of [false, true]) {
      const userId = await newUser("pro", { reviewInBriefing: inBriefing });
      await newEntry(userId);
      const old = await newEntry(userId, { title: "Notes on tides", createdAt: new Date("2026-10-01T00:00:00Z") });
      await db.annotation.create({ data: { userId, entryId: old, quote: "The moon pulls the sea.", text: "", ranges: [], createdAt: new Date("2026-10-02T00:00:00Z") } });
      replies.push(script);
      requests.length = 0;
      const [briefing] = await briefings.runDueBriefings(shanghaiMorning);
      expect(briefing).toMatchObject({ status: "ready" });
      const prompt = JSON.stringify(requests[0]);
      const artifact = await db.aiArtifact.findUniqueOrThrow({ where: { id: briefing!.artifactId! } });
      if (inBriefing) {
        expect(prompt).toContain('from your highlights');
        expect(prompt).toContain('<highlight article=\\"Notes on tides\\">The moon pulls the sea.</highlight>');
        expect(artifact.options).toMatchObject({ minutes: 5, highlights: [{ quote: "The moon pulls the sea.", title: "Notes on tides" }] });
      } else {
        expect(prompt).not.toContain("from your highlights");
        expect(artifact.options).toEqual({ minutes: 5 });
      }
      expect(await credits(userId)).toBe(20);
      await db.userPreference.update({ where: { userId }, data: { briefingEnabled: false } });
    }
  });
});

describe("scheduling", () => {
  it("finds the reader's local morning", () => {
    const morning = { enabled: true, time: "06:30", timezone: "Asia/Shanghai" };
    expect(settings.briefingDue(morning, new Date("2026-12-13T22:29:00Z"))).toBeNull();
    expect(settings.briefingDue(morning, new Date("2026-12-13T22:30:00Z"))).toBe("2026-12-14");
    expect(settings.briefingDue(morning, new Date("2026-12-14T15:59:00Z"))).toBe("2026-12-14");
    expect(settings.briefingDue(morning, new Date("2026-12-14T16:00:00Z"))).toBeNull();
    expect(settings.briefingDue({ ...morning, timezone: "America/New_York" }, shanghaiMorning)).toBe("2026-12-13");
    expect(settings.briefingDue({ ...morning, enabled: false }, shanghaiMorning)).toBeNull();
  });

  it("makes a briefing once per local day, at the front of the queue, for its credits", async () => {
    const userId = await newUser();
    // 22:31 in London, before its 23:00 briefing.
    const notYet = await newUser("pro", { briefingTimezone: "Europe/London", briefingTime: "23:00" });
    await newEntry(notYet);
    const [first, second] = [await newEntry(userId), await newEntry(userId)];
    const queued = await newEntry(userId, { createdAt: new Date("2026-12-01T00:00:00Z") });
    await queue.addToQueue(userId, { entryId: queued });
    replies.push(script);

    const started = await briefings.runDueBriefings(shanghaiMorning);
    expect(started.map((briefing) => briefing.userId)).toEqual([userId]);
    const briefing = started[0]!;
    expect(briefing).toMatchObject({ date: "2026-12-14", status: "ready", minutes: 1 });
    expect(new Set((briefing.entries as { id: string }[]).map((entry) => entry.id))).toEqual(new Set([first, second]));

    const notebook = await db.notebook.findUniqueOrThrow({ where: { id: briefing.notebookId! }, include: { sources: true } });
    expect(notebook).toMatchObject({ title: "Briefing 2026-12-14", autoGenerated: true });
    expect(notebook.sources).toHaveLength(2);
    const artifact = await db.aiArtifact.findUniqueOrThrow({ where: { id: briefing.artifactId! } });
    expect(artifact).toMatchObject({ kind: "audio_overview", status: "ready", notebookId: notebook.id, options: { minutes: 5 } });
    // The prompt asks for the chosen length.
    expect(JSON.stringify(requests[0])).toContain("5 minutes (about 750 words) long when read aloud, in about 21 turns");
    expect(await credits(userId)).toBe(20);
    expect((await queue.listQueue(userId)).map((item) => item.artifact?.id ?? item.entry?.id)).toEqual([artifact.id, queued]);

    // Later the same day, and from a second worker, nothing more happens.
    expect(await briefings.runDueBriefings(new Date("2026-12-14T03:00:00Z"))).toEqual([]);
    expect(await briefings.startBriefing(userId, "2026-12-14", settings.readBriefing((await db.userPreference.findUniqueOrThrow({ where: { userId } }))))).toBeNull();
    expect(await db.briefing.count({ where: { userId } })).toBe(1);
    expect(await credits(userId)).toBe(20);

    session.userId = userId;
    const latest = await (await latestRoute.GET(new Request("http://wallaby.test/api/briefings/latest"))).json();
    expect(latest).toEqual({ briefing: expect.objectContaining({ id: briefing.id, date: "2026-12-14", status: "ready", minutes: 1, notebookId: notebook.id, artifactId: artifact.id, entries: expect.arrayContaining([{ id: first, title: expect.any(String) }]) }) });
    session.userId = notYet;
    expect(await (await latestRoute.GET(new Request("http://wallaby.test/api/briefings/latest"))).json()).toEqual({ briefing: null });
  });
});

describe("sources", () => {
  it("takes recent, tagged, or unread articles, newest first, up to the limit, without repeats", async () => {
    const userId = await newUser();
    const now = shanghaiMorning;
    const recent = await Promise.all(Array.from({ length: 12 }, (_, index) => newEntry(userId, { createdAt: new Date(now.getTime() - (index + 1) * 60_000) })));
    await newEntry(userId, { archived: true, createdAt: new Date(now.getTime() - 30_000) });
    const old = await newEntry(userId, { createdAt: new Date("2026-11-01T00:00:00Z") });
    const tag = await db.tag.create({ data: { userId, label: "Science", slug: "science" } });
    await db.entry.update({ where: { id: old }, data: { tags: { connect: { id: tag.id } } } });
    const base = settings.readBriefing(await db.userPreference.findUniqueOrThrow({ where: { userId } }));

    const chosen = await briefings.selectBriefingSources(userId, base, now);
    expect(chosen.map((entry) => entry.id)).toEqual(recent.slice(0, 10));
    expect((await briefings.selectBriefingSources(userId, { ...base, source: { kind: "recent", limit: 3 } }, now)).map((entry) => entry.id)).toEqual(recent.slice(0, 3));
    expect((await briefings.selectBriefingSources(userId, { ...base, source: { kind: "tag", tag: "science" } }, now)).map((entry) => entry.id)).toEqual([old]);
    expect((await briefings.selectBriefingSources(userId, { ...base, source: { kind: "unread", limit: 10 } }, now))).toHaveLength(10);

    // Articles in an earlier briefing are not new.
    await db.briefing.create({ data: { userId, date: "2026-12-13", status: "ready", minutes: 5, entries: chosen.slice(0, 8), createdAt: new Date(now.getTime() - 86_400_000) } });
    expect((await briefings.selectBriefingSources(userId, base, now)).map((entry) => entry.id)).toEqual(recent.slice(8));
  });

  it("stops before the sources are too long for one request", async () => {
    const userId = await newUser();
    const paragraph = `<p>${"word ".repeat(40_000)}</p>`;
    const huge = paragraph.repeat(2);
    const [a, b] = [await newEntry(userId, {}, huge), await newEntry(userId, {}, huge)];
    const small = await newEntry(userId, { createdAt: new Date("2026-12-13T11:00:00Z") });
    const chosen = await briefings.selectBriefingSources(userId, settings.readBriefing(await db.userPreference.findUniqueOrThrow({ where: { userId } })), shanghaiMorning);
    // About 400,000 characters each would pass 600,000 together; one fits, and the short one after it.
    expect(chosen.map((entry) => entry.id)).toHaveLength(2);
    expect([a, b]).toContain(chosen[0]!.id);
    expect(chosen[1]!.id).toBe(small);
  });
});

describe("charging and skipping", () => {
  it("skips a day with nothing new, without charging or a notebook", async () => {
    const userId = await newUser();
    await newEntry(userId, { createdAt: new Date("2026-11-01T00:00:00Z") });
    const [briefing] = await briefings.runDueBriefings(shanghaiMorning);
    expect(briefing).toMatchObject({ userId, status: "skipped", reason: "no_new_articles" });
    expect(requests).toHaveLength(0);
    expect(await credits(userId)).toBe(0);
    expect(await db.notebook.count({ where: { userId } })).toBe(0);
  });

  it("skips, and says so, without the credits or the plan", async () => {
    const poor = await newUser();
    await newEntry(poor);
    await db.aiUsage.create({ data: { userId: poor, feature: "studio", credits: 3_990, createdAt: shanghaiMorning } });
    const plus = await newUser("plus");
    await newEntry(plus);
    const results = await briefings.runDueBriefings(shanghaiMorning);
    expect(results.find((briefing) => briefing.userId === poor)).toMatchObject({ status: "skipped", reason: "credits" });
    expect(results.find((briefing) => briefing.userId === plus)).toMatchObject({ status: "skipped", reason: "plan" });
    expect(requests).toHaveLength(0);
    expect(await credits(poor)).toBe(3_990);
    expect(await db.notebook.count({ where: { userId: { in: [poor, plus] } } })).toBe(0);
  });

  it("does not charge a failure, and tries again the next day", async () => {
    const userId = await newUser();
    await newEntry(userId);
    replies.push(new Error("socket hang up"));
    const [failed] = await briefings.runDueBriefings(shanghaiMorning);
    expect(failed).toMatchObject({ status: "failed" });
    expect(await credits(userId)).toBe(0);
    expect(await db.notebook.count({ where: { userId } })).toBe(0);
    expect(await queue.listQueue(userId)).toEqual([]);

    // The next morning the same articles are still new.
    replies.push(script);
    const nextMorning = new Date(shanghaiMorning.getTime() + 86_400_000);
    await newEntry(userId, { createdAt: new Date(nextMorning.getTime() - 3_600_000) });
    const [retried] = await briefings.runDueBriefings(nextMorning);
    expect(retried).toMatchObject({ date: "2026-12-15", status: "ready" });
    expect(await credits(userId)).toBe(20);
  });

  it("finishes a briefing whose overview the Studio worker made, and removes its notebook after a week", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const notebook = await db.notebook.create({ data: { userId, title: "Briefing 2026-12-01", autoGenerated: true, createdAt: new Date("2026-12-01T00:00:00Z"), sources: { create: [{ entryId }] } } });
    const artifact = await db.aiArtifact.create({ data: { userId, notebookId: notebook.id, kind: "audio_overview", status: "ready", content: script } });
    const briefing = await db.briefing.create({ data: { userId, date: "2026-12-01", status: "running", minutes: 5, notebookId: notebook.id, artifactId: artifact.id, entries: [] } });
    const kept = await db.notebook.create({ data: { userId, title: "Mine", createdAt: new Date("2026-12-01T00:00:00Z") } });

    await briefings.reconcileBriefings();
    expect(await db.briefing.findUniqueOrThrow({ where: { id: briefing.id } })).toMatchObject({ status: "ready" });
    expect((await queue.listQueue(userId))[0]).toMatchObject({ artifact: { id: artifact.id } });

    expect(await briefings.removeOldBriefingNotebooks(shanghaiMorning)).toBeGreaterThanOrEqual(1);
    expect(await db.notebook.findUnique({ where: { id: notebook.id } })).toBeNull();
    expect(await db.notebook.findUnique({ where: { id: kept.id } })).not.toBeNull();
    // The overview and its queue item go with the notebook; the briefing's record stays.
    expect(await queue.listQueue(userId)).toEqual([]);
    expect(await db.briefing.findUniqueOrThrow({ where: { id: briefing.id } })).toMatchObject({ notebookId: null, artifactId: null });
  });
});
