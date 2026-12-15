import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("../..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let artifacts: typeof import("@/lib/ai/artifacts");
let briefings: typeof import("@/lib/briefings");
let entitlements: typeof import("@/lib/billing/entitlements");
let llm: typeof import("@/lib/ai/llm");
let background: typeof import("@/lib/background-work");
let heartbeat: typeof import("@/lib/worker-heartbeat");

/** A stand-in Claude: each call takes the next reply, a document or a function of the request options. */
type Reply = unknown | ((options: { signal?: AbortSignal }) => Promise<unknown>);
const replies: Reply[] = [];
const fakeClaude = {
  beta: {
    messages: {
      parse: async (_body: unknown, options: { signal?: AbortSignal } = {}) => {
        const next = replies.shift();
        const parsed = typeof next === "function" ? await next(options) : next;
        return { stop_reason: "end_turn", parsed_output: parsed, usage: { input_tokens: 100, output_tokens: 20 } };
      },
    },
  },
};
const faq = { title: "Tides FAQ", items: [{ question: "Why two tides?", answer: "The moon [1]." }] };

async function newUser() {
  const id = (await db.user.create({ data: { username: `bg-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  await entitlements.grantPlan(id, "pro");
  return id;
}

async function newEntry(userId: string) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/", title: "Tides", content: "<p>The moon pulls the sea.</p><p>Two tides a day.</p>" } })).id;
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeAll(async () => {
  directory = join(".test-runs", `background-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "background.db")}`;
  for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY: "test-key", DATABASE_URL: databaseUrl, WALLABY_MEDIA_DIR: resolve(directory, "storage", "media") })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await mkdir(resolve(directory, "storage"), { recursive: true });
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  artifacts = await import("@/lib/ai/artifacts");
  briefings = await import("@/lib/briefings");
  entitlements = await import("@/lib/billing/entitlements");
  llm = await import("@/lib/ai/llm");
  background = await import("@/lib/background-work");
  heartbeat = await import("@/lib/worker-heartbeat");
  const { AnthropicTextProvider } = await import("@/lib/ai/providers/anthropic");
  llm.setTextProvider(new AnthropicTextProvider(fakeClaude as never, "claude-opus-5-5"));
}, 60_000);

afterAll(async () => {
  llm?.setTextProvider(null);
  await db?.$disconnect();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  replies.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("stale Studio items", () => {
  it("queues a stale item again while it has attempts left, and fails it as interrupted after that", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const retry = await db.aiArtifact.create({ data: { userId, entryId, kind: "faq", status: "running", attempts: 2, lockedAt: minutesAgo(25) } });
    const spent = await db.aiArtifact.create({ data: { userId, entryId, kind: "timeline", status: "running", attempts: 3, lockedAt: minutesAgo(25) } });
    const fresh = await db.aiArtifact.create({ data: { userId, entryId, kind: "mind_map", status: "running", attempts: 3, lockedAt: minutesAgo(5) } });

    expect(await artifacts.recoverStaleArtifacts({ userId })).toEqual({ requeued: 1, failed: 1 });
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: retry.id } })).toMatchObject({ status: "queued", lockedAt: null, attempts: 2 });
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: spent.id } })).toMatchObject({ status: "failed", lockedAt: null, error: artifacts.interruptedArtifactMessage });
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ status: "running" });
  });

  it("does not hand back a stuck item for a new request", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const stuck = await db.aiArtifact.create({ data: { userId, entryId, kind: "faq", status: "running", attempts: 3, lockedAt: minutesAgo(60) } });
    const requested = await artifacts.requestArtifact(userId, "faq", { entryId }, { regenerate: true });
    expect(requested.id).not.toBe(stuck.id);
    expect(requested.status).toBe("queued");
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: "failed" });
  });

  it("puts an item back in the queue, without using an attempt, when the worker stops mid-call", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const queued = await artifacts.requestArtifact(userId, "faq", { entryId });
    const controller = new AbortController();
    replies.push(async ({ signal }: { signal?: AbortSignal }) => {
      expect(signal).toBeDefined();
      controller.abort();
      throw new Error("Request was aborted.");
    });
    expect(await artifacts.processArtifact(queued.id, { signal: controller.signal })).toBeNull();
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({ status: "queued", attempts: 0, lockedAt: null, error: null });
    expect(await db.aiUsage.count({ where: { userId } })).toBe(0);

    // The next worker finishes it.
    replies.push(faq);
    expect(await artifacts.processArtifact(queued.id)).toMatchObject({ status: "ready", attempts: 1 });
  });

  it("puts an item back, without using an attempt, while the provider is down, and pauses the loop", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const { aiCalls } = await import("@/lib/metrics");
    artifacts.resetAiProviderOutage();
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const queued = await artifacts.requestArtifact(userId, "faq", { entryId });
    const before = aiCalls.get({ feature: "studio", outcome: "failed" });
    replies.push(async () => { throw new Anthropic.APIConnectionError({ message: "Connection refused" }); });

    expect(await artifacts.processArtifact(queued.id, { retryProviderOutages: true })).toBeNull();
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({ status: "queued", attempts: 0, lockedAt: null });
    expect(aiCalls.get({ feature: "studio", outcome: "failed" }) - before).toBe(1);
    expect(artifacts.aiProviderPauseRemainingMs()).toBeGreaterThan(10_000);
    expect(artifacts.aiProviderPauseMs(1)).toBe(15_000);
    expect(artifacts.aiProviderPauseMs(10)).toBe(5 * 60_000);

    // The provider is back: the item is made, and the pause ends.
    replies.push(faq);
    expect(await artifacts.processArtifact(queued.id, { retryProviderOutages: true })).toMatchObject({ status: "ready", attempts: 1 });
    expect(artifacts.aiProviderPauseRemainingMs()).toBe(0);
  });

  it("puts an item the provider failed on behind the rest of the queue", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    artifacts.resetAiProviderOutage();
    await db.aiArtifact.updateMany({ where: { status: "queued" }, data: { status: "failed" } });
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const first = await artifacts.requestArtifact(userId, "faq", { entryId });
    const second = await artifacts.requestArtifact(userId, "timeline", { entryId });
    await db.aiArtifact.update({ where: { id: first.id }, data: { createdAt: minutesAgo(10), updatedAt: minutesAgo(10) } });
    expect(await artifacts.nextQueuedArtifactId()).toBe(first.id);

    replies.push(async () => { throw new Anthropic.InternalServerError(500, undefined, "Internal error", new Headers()); });
    expect(await artifacts.processArtifact(first.id, { retryProviderOutages: true })).toBeNull();
    expect(await artifacts.nextQueuedArtifactId()).toBe(second.id);
    artifacts.resetAiProviderOutage();
  });

  it("uses an attempt for a call that timed out, and fails an item that has waited a day for its provider", async () => {
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const { aiCalls } = await import("@/lib/metrics");
    artifacts.resetAiProviderOutage();
    const userId = await newUser();
    const entryId = await newEntry(userId);
    const timedOut = await artifacts.requestArtifact(userId, "faq", { entryId });
    const before = aiCalls.get({ feature: "studio", outcome: "timeout" });
    replies.push(async () => { throw new Anthropic.APIConnectionTimeoutError(); });
    expect(await artifacts.processArtifact(timedOut.id, { retryProviderOutages: true })).toBeNull();
    expect(await db.aiArtifact.findUniqueOrThrow({ where: { id: timedOut.id } })).toMatchObject({ status: "queued", attempts: 1 });
    expect(aiCalls.get({ feature: "studio", outcome: "timeout" }) - before).toBe(1);

    const old = await artifacts.requestArtifact(userId, "timeline", { entryId });
    await db.aiArtifact.update({ where: { id: old.id }, data: { createdAt: minutesAgo(25 * 60) } });
    replies.push(async () => { throw new Anthropic.APIConnectionError({ message: "Connection refused" }); });
    expect(await artifacts.processArtifact(old.id, { retryProviderOutages: true })).toMatchObject({ status: "failed", error: "The assistant could not be reached. Try again shortly." });

    // Without the worker's retries (a reader waiting in the web app), it fails at once as before.
    const direct = await artifacts.requestArtifact(userId, "mind_map", { entryId });
    replies.push(async () => { throw new Anthropic.APIConnectionError({ message: "Connection refused" }); });
    expect(await artifacts.processArtifact(direct.id)).toMatchObject({ status: "failed" });
    artifacts.resetAiProviderOutage();
  });

  it("fails a briefing whose audio overview was interrupted for good", async () => {
    const userId = await newUser();
    const notebook = await db.notebook.create({ data: { userId, title: "Briefing", autoGenerated: true } });
    const artifact = await db.aiArtifact.create({ data: { userId, notebookId: notebook.id, kind: "audio_overview", status: "running", attempts: 3, lockedAt: minutesAgo(30) } });
    const briefing = await db.briefing.create({ data: { userId, date: "2026-12-14", status: "running", minutes: 5, entries: [], artifactId: artifact.id, notebookId: artifact.notebookId } });
    const abandoned = await db.briefing.create({ data: { userId, date: "2026-12-13", status: "queued", minutes: 5, entries: [], createdAt: minutesAgo(45) } });

    await artifacts.recoverStaleArtifacts({ userId });
    await briefings.reconcileBriefings();
    expect(await db.briefing.findUniqueOrThrow({ where: { id: briefing.id } })).toMatchObject({ status: "failed", reason: artifacts.interruptedArtifactMessage });
    expect(await db.notebook.count({ where: { id: artifact.notebookId! } })).toBe(0);
    expect(await db.briefing.findUniqueOrThrow({ where: { id: abandoned.id } })).toMatchObject({ status: "failed" });
  });
});

describe("the administrator's view", () => {
  it("counts work by state and lists recent failures with their errors", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await db.aiArtifact.create({ data: { userId, entryId, kind: "summary", status: "queued", createdAt: minutesAgo(90) } });
    await db.aiArtifact.create({ data: { userId, entryId, kind: "illustration", status: "failed", error: "The image service failed (HTTP 500)" } });
    await db.feedSubscription.create({ data: { userId, url: `https://example.com/${randomUUID()}.xml`, title: "Feed", tags: [], failures: 2, error: "The feed could not be read" } });

    const report = await background.backgroundWorkReport();
    const artifactsRow = report.counts.find((row) => row.kind === "artifact")!;
    expect(artifactsRow.queued).toBeGreaterThanOrEqual(1);
    expect(artifactsRow.failed).toBeGreaterThanOrEqual(1);
    expect(report.counts.find((row) => row.kind === "feed")!.failed).toBeGreaterThanOrEqual(1);
    expect(report.oldestQueuedAt!.getTime()).toBeLessThanOrEqual(minutesAgo(89).getTime());
    expect(report.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "artifact", error: "The image service failed (HTTP 500)" }),
      expect.objectContaining({ kind: "feed", error: "The feed could not be read" }),
    ]));
    expect(report.failures.length).toBeLessThanOrEqual(20);
  });

  it("stops touching the heartbeat file while a worker loop is hung", async () => {
    const { rm: remove } = await import("node:fs/promises");
    await remove(heartbeat.heartbeatFile(), { force: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const controller = new AbortController();
    heartbeat.startHeartbeat(controller.signal, { stalled: () => ["imports"] });
    await new Promise((done) => setTimeout(done, 200));
    controller.abort();
    await expect(stat(heartbeat.heartbeatFile())).rejects.toThrow();
    expect(error.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>))
      .toContainEqual(expect.objectContaining({ event: "worker.loop_stalled", loops: ["imports"] }));

    const healthy = new AbortController();
    heartbeat.startHeartbeat(healthy.signal, { stalled: () => [] });
    await vi.waitFor(async () => expect((await stat(heartbeat.heartbeatFile())).isFile()).toBe(true));
    healthy.abort();
  });

  it("records the worker's heartbeat in the database and the storage folder", async () => {
    const startedAt = new Date(Date.now() - 60_000);
    await heartbeat.beat({ id: "worker-test", startedAt });
    const latest = await heartbeat.latestHeartbeat();
    expect(latest).toMatchObject({ id: "worker-test", pid: process.pid });
    expect((await background.backgroundWorkReport()).heartbeat).toMatchObject({ host: "worker-test" });
    const file = await stat(heartbeat.heartbeatFile());
    expect(Date.now() - file.mtimeMs).toBeLessThan(10_000);
    expect(heartbeat.heartbeatFile()).toBe(resolve(directory, "storage", "worker-heartbeat"));
  });
});
