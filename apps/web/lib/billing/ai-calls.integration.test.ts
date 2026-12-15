import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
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
let entitlements: typeof import("@/lib/billing/entitlements");
let artifacts: typeof import("@/lib/ai/artifacts");
let ask: typeof import("@/lib/ai/ask");
let llm: typeof import("@/lib/ai/llm");
let http: typeof import("@/lib/ai/http");
let usageReport: typeof import("@/lib/usage-report");

/** A stand-in Claude whose answers wait until the test lets them finish. */
let finishAnswers: () => void = () => {};
let answersDone = Promise.resolve();
const fakeClaude = {
  beta: {
    messages: {
      stream: () => {
        const handlers: ((text: string) => void)[] = [];
        return {
          on: (_event: string, handler: (text: string) => void) => { handlers.push(handler); },
          finalMessage: async () => {
            await answersDone;
            handlers.forEach((handler) => handler("The moon [1]."));
            return { stop_reason: "end_turn", content: [{ type: "text", text: "The moon [1]." }], usage: { input_tokens: 50, output_tokens: 10 } };
          },
        };
      },
    },
  },
};

async function newUser(plan: "plus" | "pro" = "pro") {
  const id = (await db.user.create({ data: { username: `ai-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  await entitlements.grantPlan(id, plan);
  return id;
}

async function newEntry(userId: string) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: "https://example.com/", title: "Tides", content: "<p>The moon pulls the sea.</p><p>Two tides a day.</p>" } })).id;
}

beforeAll(async () => {
  directory = join(".test-runs", `ai-calls-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "ai-calls.db")}`;
  for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY: "test-key", DATABASE_URL: databaseUrl })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  entitlements = await import("@/lib/billing/entitlements");
  artifacts = await import("@/lib/ai/artifacts");
  ask = await import("@/lib/ai/ask");
  llm = await import("@/lib/ai/llm");
  http = await import("@/lib/ai/http");
  usageReport = await import("@/lib/usage-report");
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
  answersDone = Promise.resolve();
  vi.unstubAllEnvs();
});

describe("AI calls in flight", () => {
  it("lets at most two calls through at once, however many start together", async () => {
    const userId = await newUser();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => entitlements.reserveAiCall(userId, "ask", 2)));
    const passed = results.filter((result) => result.status === "fulfilled");
    expect(passed).toHaveLength(2);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ name: "AiAccessError", reason: "busy" });
    }
    // Releasing one makes room for another.
    await (passed[0] as PromiseFulfilledResult<{ release: () => Promise<void> }>).value.release();
    const next = await entitlements.reserveAiCall(userId, "ask", 2);
    await expect(entitlements.reserveAiCall(userId, "ask", 2)).rejects.toMatchObject({ reason: "busy" });
    await next.release();
    await (passed[1] as PromiseFulfilledResult<{ release: () => Promise<void> }>).value.release();
    expect(await db.aiReservation.count({ where: { userId } })).toBe(0);
  });

  it("holds the credits of calls in flight, so concurrent calls can't overspend", async () => {
    const userId = await newUser("plus");
    // 1,000 credits a month; 3 are left.
    await db.aiUsage.create({ data: { userId, feature: "studio", credits: 997 } });
    const results = await Promise.allSettled([entitlements.reserveAiCall(userId, "ask", 2), entitlements.reserveAiCall(userId, "ask", 2)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { reason: "credits" } });
  });

  it("stops counting a reservation once it expires", async () => {
    const userId = await newUser();
    await db.aiReservation.createMany({ data: [
      { userId, feature: "ask", credits: 2, expiresAt: new Date(Date.now() - 1_000) },
      { userId, feature: "ask", credits: 2, expiresAt: new Date(Date.now() - 1_000) },
    ] });
    const reservation = await entitlements.reserveAiCall(userId, "ask", 2);
    await reservation.release();
    expect(await db.aiReservation.count({ where: { userId } })).toBe(2);
  });

  it("counts queued and running Studio items, and refuses a third with 429", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await artifacts.requestArtifact(userId, "faq", { entryId });
    await artifacts.requestArtifact(userId, "timeline", { entryId });
    // Asking for the same item again returns it rather than counting twice.
    await artifacts.requestArtifact(userId, "faq", { entryId });
    const refusal = await artifacts.requestArtifact(userId, "mind_map", { entryId }).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ reason: "busy" });
    const response = http.aiErrorResponse(refusal)!;
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: "too_many_ai_requests", details: { feature: "studio" } } });
    await expect(ask.askQuestion(userId, { entryId }, "Why?")).rejects.toMatchObject({ reason: "busy" });
  });

  it("frees an answer's place when it finishes or fails", async () => {
    vi.stubEnv("WALLABY_AI_MAX_IN_FLIGHT", "1");
    const userId = await newUser();
    const entryId = await newEntry(userId);
    answersDone = new Promise((resolve) => { finishAnswers = resolve; });
    const first = ask.askQuestion(userId, { entryId }, "Why?");
    await vi.waitFor(async () => expect(await db.aiReservation.count({ where: { userId } })).toBe(1));
    await expect(ask.askQuestion(userId, { entryId }, "And?")).rejects.toMatchObject({ reason: "busy" });
    finishAnswers();
    await expect(first).resolves.toMatchObject({ message: { content: "The moon [1]." } });
    expect(await db.aiReservation.count({ where: { userId } })).toBe(0);
    expect(await db.aiUsage.count({ where: { userId } })).toBe(1);
    await expect(ask.askQuestion(userId, { entryId }, "Why?", undefined, { threadId: "missing" })).rejects.toMatchObject({ name: "SourceNotFoundError" });
    expect(await db.aiReservation.count({ where: { userId } })).toBe(0);
  });
});

describe("AI tokens by day", () => {
  it("adds up calls, tokens, and credits per day and feature", async () => {
    const userId = await newUser();
    const now = new Date("2030-01-10T12:00:00Z");
    await db.aiUsage.createMany({ data: [
      { userId, feature: "ask", credits: 2, inputTokens: 100, outputTokens: 10, createdAt: new Date("2030-01-10T08:00:00Z") },
      { userId, feature: "ask", credits: 2, inputTokens: 50, outputTokens: 5, createdAt: new Date("2030-01-10T09:00:00Z") },
      { userId, feature: "summary", credits: 3, inputTokens: 300, outputTokens: 40, createdAt: new Date("2030-01-09T09:00:00Z") },
      { userId, feature: "summary", credits: 3, inputTokens: 1, outputTokens: 1, createdAt: new Date("2029-12-01T09:00:00Z") },
    ] });
    expect(await usageReport.aiTokenReport({ now })).toEqual([
      { day: "2030-01-10", feature: "ask", calls: 2, inputTokens: 150, outputTokens: 15, credits: 4 },
      { day: "2030-01-09", feature: "summary", calls: 1, inputTokens: 300, outputTokens: 40, credits: 3 },
    ]);
  });
});
