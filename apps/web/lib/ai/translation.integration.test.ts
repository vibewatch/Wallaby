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

/** Route handlers authenticate as whoever this says; the real check needs a session or a token. */
const caller = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/api-auth", async () => ({
  authenticateApiRequest: async () => caller.userId,
  unauthorized: () => Response.json({ error: { code: "access_denied", message: "Authentication required" } }, { status: 401 }),
}));

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let artifacts: typeof import("@/lib/ai/artifacts");
let sources: typeof import("@/lib/ai/sources");
let llm: typeof import("@/lib/ai/llm");
let entitlements: typeof import("@/lib/billing/entitlements");
let preferencesRoute: typeof import("@/app/api/preferences/route");
let statusRoute: typeof import("@/app/api/ai/status/route");

/** A stand-in Claude: `parse` answers each request with the next queued document, or translates by prefixing. */
const replies: unknown[] = [];
const requests: { messages: { content: { text: string }[] }[] }[] = [];
const fakeClaude = {
  beta: {
    messages: {
      parse: async (body: { messages: { content: { text: string }[] }[] }) => {
        requests.push(body);
        const next = replies.length ? replies.shift() : { paragraphs: [...body.messages[0].content[0].text.matchAll(/<paragraph n="\d+">\n([\s\S]*?)\n<\/paragraph>/g)].map((match) => `译：${match[1]}`) };
        return { stop_reason: "end_turn", parsed_output: next, usage: { input_tokens: 100, output_tokens: 20 } };
      },
      stream: () => { throw new Error("not used"); },
    },
  },
};

const article = "<h2>Tides</h2><p>The moon pulls the sea.</p><ul><li>Two tides a day.</li><li>Spring and neap tides.</li></ul><p>The end.</p>";

async function newUser(plan?: "plus" | "pro", preference: { language?: string; translationLanguage?: string } = {}) {
  const id = (await db.user.create({ data: { username: `translation-${randomUUID().slice(0, 8)}`, preference: { create: preference } } })).id;
  if (plan) await entitlements.grantPlan(id, plan);
  return id;
}

async function newEntry(userId: string, content = article) {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: `https://example.com/${randomUUID()}`, title: "Tides", content } })).id;
}

async function credits(userId: string) {
  return (await entitlements.planState(userId)).creditsUsed;
}

beforeAll(async () => {
  directory = join(".test-runs", `translation-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "translation.db")}`;
  for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY: "test-key", DATABASE_URL: databaseUrl })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  artifacts = await import("@/lib/ai/artifacts");
  sources = await import("@/lib/ai/sources");
  llm = await import("@/lib/ai/llm");
  entitlements = await import("@/lib/billing/entitlements");
  preferencesRoute = await import("@/app/api/preferences/route");
  statusRoute = await import("@/app/api/ai/status/route");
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
  requests.length = 0;
  caller.userId = null;
});

describe("translations", () => {
  it("translates every speech paragraph, aligned one to one, and charges by length", async () => {
    const userId = await newUser("plus");
    const entryId = await newEntry(userId);
    const queued = await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "zh-cn" });
    expect(queued).toMatchObject({ kind: "translation", language: "zh-CN", credits: 2, status: "queued" });
    const ready = await artifacts.processArtifact(queued.id);
    const original = sources.articleParagraphs(article);
    expect(original).toHaveLength(5);
    expect(ready).toMatchObject({ status: "ready", title: "Chinese (China) translation of Tides", content: { language: "zh-CN", paragraphs: original.map((paragraph) => `译：${paragraph}`) } });
    expect(await credits(userId)).toBe(2);
    expect(await db.aiUsage.findFirst({ where: { userId }, select: { feature: true } })).toEqual({ feature: "translation" });
  });

  it("is made once per article and language, and reopening it is free", async () => {
    const userId = await newUser("plus");
    const entryId = await newEntry(userId);
    const first = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "es" })).id);
    expect(await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "es" })).toMatchObject({ id: first!.id, status: "ready" });
    expect(requests).toHaveLength(1);
    expect(await credits(userId)).toBe(2);
    // Another language is another translation.
    const japanese = await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "ja" });
    expect(japanese.id).not.toBe(first!.id);
    expect(japanese.status).toBe("queued");
  });

  it("costs 2 credits per 5,000 characters", async () => {
    const userId = await newUser("plus");
    const long = Array.from({ length: 12 }, (_, index) => `<p>${String(index).padEnd(1_000, " word")}</p>`).join("");
    const queued = await artifacts.requestArtifact(userId, "translation", { entryId: await newEntry(userId, long) }, { language: "fr" });
    expect(queued.credits).toBe(6);
    await artifacts.processArtifact(queued.id);
    // Long articles go to the model in batches, each checked for its paragraph count.
    expect(requests.length).toBeGreaterThan(1);
    expect(await credits(userId)).toBe(6);
  });

  it("retries once when the paragraph count is wrong", async () => {
    const userId = await newUser("plus");
    const entryId = await newEntry(userId);
    replies.push({ paragraphs: ["one", "two"] });
    const ready = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "de" })).id);
    expect(requests).toHaveLength(2);
    expect(ready).toMatchObject({ status: "ready" });
    expect((ready!.content as { paragraphs: string[] }).paragraphs).toHaveLength(5);
  });

  it("fails without charging when the count is wrong twice", async () => {
    const userId = await newUser("plus");
    const entryId = await newEntry(userId);
    replies.push({ paragraphs: ["one"] }, { paragraphs: ["one", "two", "three", "four", "five", "six"] });
    const failed = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "translation", { entryId }, { language: "de" })).id);
    expect(failed).toMatchObject({ status: "failed", error: expect.stringContaining("aligned") });
    expect(await credits(userId)).toBe(0);
  });

  it("defaults to the reader's translation language, then interface language, then Chinese", async () => {
    const chosen = await newUser("plus", { translationLanguage: "pt-BR" });
    expect(await artifacts.requestArtifact(chosen, "translation", { entryId: await newEntry(chosen) })).toMatchObject({ language: "pt-BR" });
    const french = await newUser("plus", { language: "fr" });
    expect(await artifacts.requestArtifact(french, "translation", { entryId: await newEntry(french) })).toMatchObject({ language: "fr" });
    const english = await newUser("plus");
    expect(await artifacts.requestArtifact(english, "translation", { entryId: await newEntry(english) })).toMatchObject({ language: "zh-CN" });
  });

  it("needs a plan, one article, and a real language", async () => {
    const free = await newUser();
    await expect(artifacts.requestArtifact(free, "translation", { entryId: await newEntry(free) })).rejects.toMatchObject({ reason: "plan", feature: "translation" });
    const userId = await newUser("plus");
    const notebook = await db.notebook.create({ data: { userId, title: "Sea", sources: { create: [{ entryId: await newEntry(userId) }] } } });
    await expect(artifacts.requestArtifact(userId, "translation", { notebookId: notebook.id })).rejects.toThrow("one article at a time");
    await expect(artifacts.requestArtifact(userId, "translation", { entryId: await newEntry(userId) }, { language: "not a language" })).rejects.toThrow("Choose a language");
  });
});

describe("GET and PATCH /api/preferences", () => {
  const patch = (body: unknown) => preferencesRoute.PATCH(new Request("http://wallaby.test/api/preferences", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

  it("reads and changes the translation language", async () => {
    caller.userId = await newUser();
    expect(await (await preferencesRoute.GET(new Request("http://wallaby.test/api/preferences"))).json()).toMatchObject({ translationLanguage: "zh-CN" });
    const changed = await patch({ translationLanguage: "ja" });
    expect(await changed.json()).toMatchObject({ translationLanguage: "ja" });
    expect((await patch({ translationLanguage: "Klingon!" })).status).toBe(400);
    expect((await patch({ unknown: true })).status).toBe(400);
    expect(await (await patch({})).json()).toMatchObject({ translationLanguage: "ja" });
  });
});

describe("GET /api/ai/status", () => {
  it("lists every feature with its plan, availability, and price", async () => {
    caller.userId = await newUser("plus");
    const body = await (await statusRoute.GET(new Request("http://wallaby.test/api/ai/status"))).json();
    expect(body.features).toMatchObject({
      library_ask: { included: true, available: true, credits: 2 },
      translation: { included: true, available: true, credits: 2, perCharacters: 5_000 },
      briefing: { included: false, credits: 20 },
      narration: { included: true, credits: 0 },
    });
  });
});
