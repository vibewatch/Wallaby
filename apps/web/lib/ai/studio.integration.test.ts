import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import Stripe from "stripe";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("../..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

const saved: Record<string, string | undefined> = {};
const environment = {
  ANTHROPIC_API_KEY: "test-key",
  STRIPE_SECRET_KEY: "sk_test_wallaby", STRIPE_WEBHOOK_SECRET: "whsec_wallaby", STRIPE_PRICE_PLUS: "price_plus", STRIPE_PRICE_PRO: "price_pro",
};

let directory: string;
let db: typeof import("@/lib/db").db;
let artifacts: typeof import("@/lib/ai/artifacts");
let ask: typeof import("@/lib/ai/ask");
let llm: typeof import("@/lib/ai/llm");
let availability: typeof import("@/lib/ai/availability");
let entitlements: typeof import("@/lib/billing/entitlements");
let stripe: typeof import("@/lib/billing/stripe");

/** A stand-in Claude: `parse` returns the next queued document, `stream` the next answer. */
const replies: { parse: unknown[]; stream: string[] } = { parse: [], stream: [] };
const requests: unknown[] = [];
const fakeClaude = {
  beta: {
    messages: {
      parse: async (body: unknown) => {
        requests.push(body);
        const next = replies.parse.shift();
        if (next instanceof Error) throw next;
        return { stop_reason: next === "refusal" ? "refusal" : "end_turn", parsed_output: next === "refusal" ? null : next, usage: { input_tokens: 100, output_tokens: 20 } };
      },
      stream: (body: unknown) => {
        requests.push(body);
        const handlers: ((text: string) => void)[] = [];
        const text = replies.stream.shift() ?? "";
        return {
          on: (_event: string, handler: (text: string) => void) => { handlers.push(handler); },
          finalMessage: async () => {
            for (const piece of text.match(/.{1,8}/gs) ?? []) handlers.forEach((handler) => handler(piece));
            return { stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 50, output_tokens: 10 } };
          },
        };
      },
    },
  },
};

async function newUser() {
  return (await db.user.create({ data: { username: `studio-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
}

async function newEntry(userId: string, content = "<h2>Tides</h2><p>The moon pulls the sea.</p><p>Two tides a day.</p>") {
  return (await db.entry.create({ data: { userId, url: `https://example.com/${randomUUID()}`, urlHash: randomUUID(), givenUrl: `https://example.com/${randomUUID()}`, title: "Tides", content, domainName: "example.com" } })).id;
}

beforeAll(async () => {
  directory = join(".test-runs", `studio-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "studio.db")}`;
  for (const [name, value] of Object.entries({ ...environment, DATABASE_URL: databaseUrl, WALLABY_MEDIA_DIR: resolve(directory, "media") })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  artifacts = await import("@/lib/ai/artifacts");
  ask = await import("@/lib/ai/ask");
  llm = await import("@/lib/ai/llm");
  availability = await import("@/lib/ai/availability");
  entitlements = await import("@/lib/billing/entitlements");
  stripe = await import("@/lib/billing/stripe");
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
  vi.unstubAllGlobals();
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  replies.parse = [];
  replies.stream = [];
  requests.length = 0;
});

const summary = { tldr: "The moon makes tides.", keyPoints: ["Gravity", "Two a day"], questions: ["Why two?"] };

describe("plans and credits", () => {
  it("keeps Studio features behind a plan", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await expect(artifacts.requestArtifact(userId, "summary", { entryId })).rejects.toMatchObject({ reason: "plan" });
    await expect(ask.askQuestion(userId, { entryId }, "Why?")).rejects.toMatchObject({ reason: "plan" });
    expect(await db.aiArtifact.count({ where: { userId } })).toBe(0);
  });

  it("charges a finished summary once and reuses it", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "plus");
    replies.parse.push(summary);
    const queued = await artifacts.requestArtifact(userId, "summary", { entryId });
    const ready = await artifacts.processArtifact(queued.id);
    expect(ready).toMatchObject({ status: "ready", title: "Summary of Tides", content: summary });
    expect((await entitlements.planState(userId)).creditsUsed).toBe(3);
    // The article text reaches Claude as a delimited source, not as instructions.
    expect(JSON.stringify(requests[0])).toContain('<source id=\\"1\\" title=\\"Tides\\"');
    expect(await artifacts.requestArtifact(userId, "summary", { entryId })).toMatchObject({ id: queued.id });
    expect((await entitlements.planState(userId)).creditsUsed).toBe(3);
  });

  it("does not charge for a refusal or a failure", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "plus");
    replies.parse.push("refusal");
    const refused = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "briefing", { entryId })).id);
    expect(refused).toMatchObject({ status: "failed", error: expect.stringContaining("declined") });
    replies.parse.push(new Error("socket hang up"));
    const failed = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "faq", { entryId })).id);
    expect(failed).toMatchObject({ status: "failed" });
    expect((await entitlements.planState(userId)).creditsUsed).toBe(0);
  });

  it("stops at the period's credits", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "plus");
    await db.aiUsage.create({ data: { userId, feature: "studio", credits: 995 } });
    await expect(artifacts.requestArtifact(userId, "briefing", { entryId })).rejects.toMatchObject({ reason: "credits" });
  });

  it("keeps audio overviews and illustrations for Pro", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "plus");
    await expect(artifacts.requestArtifact(userId, "audio_overview", { entryId })).rejects.toMatchObject({ reason: "plan" });
    await expect(artifacts.requestArtifact(userId, "illustration", { entryId })).rejects.toMatchObject({ reason: "unavailable" });
  });

  it("prices and places the roadmap features as the plans table says", async () => {
    const { featureCredits, plans, translationCredits } = await import("@/lib/billing/plans");
    expect(plans.free.features).toEqual([]);
    expect(plans.plus.features).toEqual(expect.arrayContaining(["library_ask", "translation", "narration"]));
    expect(plans.plus.features).not.toContain("briefing");
    expect(plans.pro.features).toEqual(expect.arrayContaining(["library_ask", "translation", "briefing"]));
    expect(featureCredits).toMatchObject({ library_ask: featureCredits.ask, briefing: featureCredits.audio_overview, translation: 2, narration: 0 });
    expect([0, 1, 5_000, 5_001, 12_000].map(translationCredits)).toEqual([2, 2, 2, 4, 6]);
    expect(availability.availableFeatures()).toMatchObject({ library_ask: true, translation: true, briefing: true });

    const userId = await newUser();
    await entitlements.grantPlan(userId, "plus");
    await expect(entitlements.assertEntitled(userId, "briefing", featureCredits.briefing)).rejects.toMatchObject({ reason: "plan", message: expect.stringContaining("Pro") });
    await expect(entitlements.assertEntitled(userId, "library_ask", featureCredits.library_ask)).resolves.toBeTruthy();
    await expect(entitlements.assertEntitled(userId, "translation", featureCredits.translation)).resolves.toBeTruthy();
    await entitlements.grantPlan(userId, "pro");
    await expect(entitlements.assertEntitled(userId, "briefing", featureCredits.briefing)).resolves.toBeTruthy();
  });

  it("does not let another reader's article be used", async () => {
    const owner = await newUser();
    const other = await newUser();
    const entryId = await newEntry(owner);
    await entitlements.grantPlan(other, "pro");
    await expect(artifacts.requestArtifact(other, "summary", { entryId })).rejects.toThrow("no longer in your library");
  });
});

describe("ask", () => {
  it("streams an answer, keeps the thread, and links its citations", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "plus");
    replies.stream.push("The moon's gravity pulls the sea [1].");
    const pieces: string[] = [];
    const { message } = await ask.askQuestion(userId, { entryId }, "What causes tides?", (text) => pieces.push(text));
    expect(pieces.join("")).toBe("The moon's gravity pulls the sea [1].");
    expect(message.sources).toEqual([{ n: 1, entryId, title: "Tides", paragraph: null }]);
    replies.stream.push("Twice a day [1].");
    await ask.askQuestion(userId, { entryId }, "How often?");
    // The follow-up carries the earlier turn.
    expect(JSON.stringify(requests[1])).toContain("What causes tides?");
    const thread = await ask.loadThread(userId, { entryId });
    expect(thread?.messages.map((item) => item.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect((await entitlements.planState(userId)).creditsUsed).toBe(4);
  });
});

describe("audio overviews and the on-device voice", () => {
  it("writes only the script on the server, for the script's credits", async () => {
    const userId = await newUser();
    const entryId = await newEntry(userId);
    await entitlements.grantPlan(userId, "pro");
    const segments = [{ speaker: "host", text: "Why two tides?" }, { speaker: "guest", text: "The moon [1]." }];
    replies.parse.push({ title: "Tides, explained", segments });
    const ready = await artifacts.processArtifact((await artifacts.requestArtifact(userId, "audio_overview", { entryId })).id);
    expect(ready).toMatchObject({ status: "ready", title: "Tides, explained", mediaPath: null, credits: 20 });
    expect((ready!.content as { segments: unknown[] }).segments).toEqual(segments);
    expect((await entitlements.planState(userId)).creditsUsed).toBe(20);
  });

  it("is not something the server makes, and depends on the voice being installed", async () => {
    expect(artifacts.isArtifactKind("narration")).toBe(false);
    expect(availability.availableFeatures().narration).toBe(true);
    availability.setOnDeviceVoiceInstalled(false);
    try {
      expect(availability.availableFeatures()).toMatchObject({ narration: false, audio_overview: false, summary: true });
      const userId = await newUser();
      await entitlements.grantPlan(userId, "pro");
      await expect(artifacts.requestArtifact(userId, "audio_overview", { entryId: await newEntry(userId) })).rejects.toThrow("not set up");
    } finally {
      availability.setOnDeviceVoiceInstalled(true);
    }
  });
});

describe("Stripe", () => {
  const snapshot = (userId: string, overrides: Record<string, unknown> = {}) => ({
    id: "sub_1", customer: "cus_1", status: "active", cancel_at_period_end: false, metadata: { wallabyUserId: userId },
    items: { data: [{ price: { id: "price_pro" }, current_period_start: 1_800_000_000, current_period_end: 1_802_592_000 }] },
    ...overrides,
  });

  it("verifies webhook signatures", () => {
    const payload = JSON.stringify({ id: "evt_1", object: "event", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: environment.STRIPE_WEBHOOK_SECRET });
    expect(stripe.verifyWebhook(payload, header).id).toBe("evt_1");
    expect(() => stripe.verifyWebhook(payload, header.replace(/v1=[0-9a-f]+/, `v1=${"0".repeat(64)}`))).toThrow();
    expect(() => stripe.verifyWebhook(payload, null)).toThrow();
  });

  it("keeps the plan in step with the subscription", async () => {
    const userId = await newUser();
    const retrieve = vi.fn(async () => snapshot(userId) as never);
    const completed = { type: "checkout.session.completed", data: { object: { mode: "subscription", subscription: "sub_1" } } } as unknown as Stripe.Event;
    expect(await stripe.handleStripeEvent(completed, retrieve)).toBe(userId);
    expect(retrieve).toHaveBeenCalledWith("sub_1");
    const state = await entitlements.planState(userId, new Date(1_801_000_000_000));
    expect(state).toMatchObject({ source: "stripe", creditsLeft: 4_000 });
    expect(state.plan.id).toBe("pro");
    // An admin cannot overwrite a paying subscription.
    await expect(entitlements.grantPlan(userId, "free")).rejects.toThrow("Stripe");

    const cancelled = { type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } } as unknown as Stripe.Event;
    await stripe.handleStripeEvent(cancelled, async () => snapshot(userId, { status: "canceled", metadata: {} }) as never);
    expect((await entitlements.planState(userId, new Date(1_801_000_000_000))).plan.id).toBe("free");
  });

  it("ignores events about customers it does not know", async () => {
    const event = { type: "customer.subscription.updated", data: { object: { id: "sub_x" } } } as unknown as Stripe.Event;
    expect(await stripe.handleStripeEvent(event, async () => snapshot("", { customer: "cus_unknown", metadata: {} }) as never)).toBeNull();
  });
});
