import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { articleHtml, evaluationArticles, fillerArticles, type EvaluationArticle } from "@/lib/ai/library-evaluation";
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
let ask: typeof import("@/lib/ai/ask");
let library: typeof import("@/lib/ai/library");
let evaluation: typeof import("@/lib/ai/library-evaluation");
let llm: typeof import("@/lib/ai/llm");
let entitlements: typeof import("@/lib/billing/entitlements");
let askRoute: typeof import("@/app/api/ai/ask/route");

/** A stand-in Claude that streams the next queued answer and records what it was sent. */
const answers: string[] = [];
const requests: { system: unknown; messages: { content: unknown }[] }[] = [];
const fakeClaude = {
  beta: {
    messages: {
      parse: async () => { throw new Error("not used"); },
      stream: (body: { system: unknown; messages: { content: unknown }[] }) => {
        requests.push(body);
        const handlers: ((text: string) => void)[] = [];
        const text = answers.shift() ?? "";
        return {
          on: (_event: string, handler: (text: string) => void) => { handlers.push(handler); },
          finalMessage: async () => {
            handlers.forEach((handler) => handler(text));
            return { stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 50, output_tokens: 10 } };
          },
        };
      },
    },
  },
};

let readerId: string;
const ids: Record<string, string> = {};

async function newUser(plan?: "plus" | "pro") {
  const id = (await db.user.create({ data: { username: `library-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
  if (plan) await entitlements.grantPlan(id, plan);
  return id;
}

async function save(userId: string, article: EvaluationArticle) {
  const entry = await db.entry.create({
    data: {
      userId, title: article.title, content: articleHtml(article), domainName: "example.com",
      url: `https://example.com/${article.key}`, givenUrl: `https://example.com/${article.key}`, urlHash: `${userId}-${article.key}`,
      tags: { connectOrCreate: article.tags.map((label) => ({ where: { userId_slug: { userId, slug: label } }, create: { userId, label, slug: label } })) },
    },
  });
  return entry.id;
}

function sourcesSent(index = 0): string {
  return JSON.stringify(requests[index].messages[0].content);
}

beforeAll(async () => {
  directory = join(".test-runs", `library-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "library.db")}`;
  for (const [name, value] of Object.entries({ ANTHROPIC_API_KEY: "test-key", DATABASE_URL: databaseUrl })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  ask = await import("@/lib/ai/ask");
  library = await import("@/lib/ai/library");
  evaluation = await import("@/lib/ai/library-evaluation");
  llm = await import("@/lib/ai/llm");
  entitlements = await import("@/lib/billing/entitlements");
  askRoute = await import("@/app/api/ai/ask/route");
  const { AnthropicTextProvider } = await import("@/lib/ai/providers/anthropic");
  llm.setTextProvider(new AnthropicTextProvider(fakeClaude as never, "claude-opus-5-5"));

  // 100 articles: the evaluation corpus and filler that answers none of its questions.
  readerId = await newUser("plus");
  for (const article of [...evaluationArticles, ...fillerArticles(100 - evaluationArticles.length)]) ids[article.key] = await save(readerId, article);
}, 120_000);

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
  answers.length = 0;
  requests.length = 0;
  caller.userId = null;
});

describe("library retrieval", () => {
  it("finds the paragraphs that answer a question, from several articles", async () => {
    const found = await library.retrieveLibraryParagraphs(readerId, "How does the moon influence life in the ocean?");
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThanOrEqual(library.libraryParagraphLimit);
    const keys = found.map((item) => `${Object.keys(ids).find((key) => ids[key] === item.entryId)}#${item.paragraph}`);
    expect(keys).toEqual(expect.arrayContaining(["tides#1", "coral#1"]));
    expect(found.every((item) => !item.title.startsWith("Community notes"))).toBe(true);
  });

  it("keeps to a tag and a save date", async () => {
    const climate = await library.retrieveLibraryParagraphs(readerId, "How does melting ice and heat affect people?", { tag: "climate" });
    const climateIds = new Set(evaluationArticles.filter((article) => article.tags.includes("climate")).map((article) => ids[article.key]));
    expect(climate.length).toBeGreaterThan(0);
    expect(climate.every((item) => climateIds.has(item.entryId))).toBe(true);
    expect(await library.retrieveLibraryParagraphs(readerId, "What causes the tides?", { since: new Date(Date.now() + 86_400_000) })).toEqual([]);
  });

  it("never reaches another reader's articles", async () => {
    const stranger = await newUser();
    expect(await library.retrieveLibraryParagraphs(stranger, "What causes the tides?")).toEqual([]);
  });

  it("recalls most of the evaluation set's relevant paragraphs", async () => {
    const report = await evaluation.measureRecall((question) => library.retrieveLibraryParagraphs(readerId, question.question, { tag: question.tag }), ids, library.libraryParagraphLimit);
    expect(report.hitRate).toBe(1);
    expect(report.paragraphRecall).toBeGreaterThanOrEqual(0.9);
  });
});

describe("asking the library", () => {
  it("answers from retrieved paragraphs and cites the article and paragraph", async () => {
    answers.push("The moon raises a bulge of water [1], and corals spawn after the full moon [2].");
    const { message, threadId } = await ask.askQuestion(readerId, { library: {} }, "How does the moon influence life in the ocean?");
    // Each source is one paragraph, named by its article.
    expect(sourcesSent()).toContain('title=\\"Why the sea rises twice a day\\"');
    const sent = sourcesSent();
    expect(sent).not.toContain("Community notes");
    expect(message.sources).toHaveLength(2);
    for (const source of message.sources) {
      expect(source).toEqual({ n: expect.any(Number), entryId: expect.any(String), title: expect.any(String), paragraph: expect.any(Number) });
      const entry = await db.entry.findUniqueOrThrow({ where: { id: source.entryId } });
      const paragraphs = (await import("@/lib/ai/sources")).articleParagraphs(entry.content);
      // The cited paragraph is the text the model was given for that number.
      expect(sent).toContain(paragraphs[source.paragraph!].slice(0, 40));
    }
    expect(new Set(message.sources.map((source) => source.entryId)).size).toBe(2);
    const thread = await db.aiThread.findUniqueOrThrow({ where: { id: threadId } });
    expect(thread).toMatchObject({ entryId: null, notebookId: null, libraryTag: null });
  });

  it("charges library questions at the ask price, under their own feature", async () => {
    const userId = await newUser("plus");
    await save(userId, evaluationArticles[0]);
    answers.push("Gravity [1].");
    await ask.askQuestion(userId, { library: {} }, "What causes the tides?");
    expect(await db.aiUsage.findMany({ where: { userId }, select: { feature: true, credits: true } })).toEqual([{ feature: "library_ask", credits: 2 }]);
  });

  it("only cites articles with the tag it was limited to", async () => {
    answers.push("Trees shade the pavement [1].");
    const { message } = await ask.askQuestion(readerId, { library: { tag: "climate" } }, "How do trees cool down a city during a heatwave?");
    const climateIds = new Set(evaluationArticles.filter((article) => article.tags.includes("climate")).map((article) => ids[article.key]));
    expect(message.sources.length).toBeGreaterThan(0);
    expect(message.sources.every((source) => climateIds.has(source.entryId))).toBe(true);
    expect(sourcesSent()).not.toContain("Why the sea rises");
    // A tag keeps its own conversation.
    expect((await ask.threadMessages(readerId, { library: { tag: "climate" } })).messages).toHaveLength(2);
  });

  it("says plainly when nothing in the library is relevant, without the model or a charge", async () => {
    const userId = await newUser("plus");
    await save(userId, evaluationArticles[0]);
    const pieces: string[] = [];
    const { message } = await ask.askQuestion(userId, { library: {} }, "Who won the 1998 football world cup?", (text) => pieces.push(text));
    expect(requests).toHaveLength(0);
    expect(message.content).toContain("couldn't find anything");
    expect(pieces.join("")).toBe(message.content);
    expect(message.sources).toEqual([]);
    expect((await entitlements.planState(userId)).creditsUsed).toBe(0);
  });

  it("keeps library questions behind a plan", async () => {
    const userId = await newUser();
    await expect(ask.askQuestion(userId, { library: {} }, "What causes the tides?")).rejects.toMatchObject({ reason: "plan", feature: "library_ask" });
  });

  it("continues a named thread and refuses one that is not the reader's", async () => {
    const userId = await newUser("plus");
    await save(userId, evaluationArticles[0]);
    answers.push("Gravity [1].", "Twice [1].");
    const first = await ask.askQuestion(userId, { library: {} }, "What causes the tides?");
    const second = await ask.askQuestion(userId, { library: {} }, "How often do tides come?", undefined, { threadId: first.threadId });
    expect(second.threadId).toBe(first.threadId);
    // Earlier answers go back without their old citation numbers.
    expect(JSON.stringify(requests[1].messages)).toContain("Gravity.");
    await expect(ask.askQuestion(readerId, { library: {} }, "What causes the tides?", undefined, { threadId: first.threadId })).rejects.toThrow("conversation no longer exists");
  });
});

describe("GET, POST, and DELETE /api/ai/ask", () => {
  const url = (query: string) => new Request(`http://wallaby.test/api/ai/ask?${query}`);

  it("streams a library answer whose done event carries paragraph citations", async () => {
    const userId = await newUser("plus");
    const entryId = await save(userId, evaluationArticles[0]);
    caller.userId = userId;
    answers.push("The moon pulls the oceans [1].");
    const response = await askRoute.POST(new Request("http://wallaby.test/api/ai/ask", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ library: { since: "2020-01-01" }, question: "What causes the tides?" }),
    }));
    expect(response.status).toBe(200);
    const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    const done = events.find((event) => event.type === "done");
    expect(done.message.sources).toEqual([{ n: 1, entryId, title: evaluationArticles[0].title, paragraph: expect.any(Number) }]);
  });

  it("rejects a body that names two targets", async () => {
    caller.userId = readerId;
    const response = await askRoute.POST(new Request("http://wallaby.test/api/ai/ask", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ library: {}, entryId: ids.tides, question: "Why?" }),
    }));
    expect(response.status).toBe(400);
  });

  it("returns and clears a conversation", async () => {
    const userId = await newUser("plus");
    const entryId = await save(userId, evaluationArticles[0]);
    caller.userId = userId;
    expect(await (await askRoute.GET(url(`entryId=${entryId}`))).json()).toEqual({ threadId: null, messages: [] });
    answers.push("Gravity [1].");
    const { threadId } = await ask.askQuestion(userId, { entryId }, "What causes the tides?");
    const body = await (await askRoute.GET(url(`entryId=${entryId}`))).json();
    expect(body).toEqual({
      threadId,
      messages: [
        { id: expect.any(String), role: "user", content: "What causes the tides?", sources: [], createdAt: expect.any(String) },
        { id: expect.any(String), role: "assistant", content: "Gravity [1].", sources: [{ n: 1, entryId, title: evaluationArticles[0].title, paragraph: null }], createdAt: expect.any(String) },
      ],
    });
    // Another reader sees nothing of it.
    caller.userId = readerId;
    expect((await (await askRoute.GET(url(`entryId=${entryId}`))).json()).messages).toEqual([]);
    caller.userId = userId;
    expect((await askRoute.DELETE(url(`entryId=${entryId}`))).status).toBe(204);
    expect((await (await askRoute.GET(url(`entryId=${entryId}`))).json()).threadId).toBeNull();
  });

  it("addresses library conversations per tag", async () => {
    caller.userId = readerId;
    const tagged = await (await askRoute.GET(url("library=1&tag=climate"))).json();
    expect(tagged.messages.length).toBeGreaterThan(0);
    expect((await askRoute.DELETE(url("library=1&tag=climate"))).status).toBe(204);
    expect((await (await askRoute.GET(url("library=1&tag=climate"))).json()).messages).toEqual([]);
    expect((await (await askRoute.GET(url("library=1"))).json()).messages.length).toBeGreaterThan(0);
    expect((await askRoute.GET(url("tag=climate"))).status).toBe(400);
    expect((await askRoute.GET(url(`library=1&entryId=${ids.tides}`))).status).toBe(400);
  });

  it("requires authentication", async () => {
    expect((await askRoute.GET(url("library=1"))).status).toBe(401);
  });
});
