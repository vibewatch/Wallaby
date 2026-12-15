import type { z } from "zod";

import { selectedTextProvider, type TextProviderId } from "@/lib/ai/provider-selection";
import { log } from "@/lib/log";
import { aiCalls, aiTokens } from "@/lib/metrics";

export { selectedTextProvider, textProviderIds, type TextProviderId } from "@/lib/ai/provider-selection";

/**
 * Wallaby's AI text service. Every feature that writes text (answers, summaries, Studio documents,
 * podcast scripts, illustration prompts) goes through `streamAnswer` and `generateStructured` here,
 * and the server picks the provider from its environment:
 *
 *   WALLABY_AI_PROVIDER=anthropic     ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN + ANTHROPIC_BASE_URL
 *   WALLABY_AI_PROVIDER=azure-openai  AZURE_OPENAI_ENDPOINT + a deployment, with a key or Microsoft Entra ID
 *   WALLABY_AI_PROVIDER=openai        OPENAI_API_KEY (+ OPENAI_BASE_URL for any OpenAI-compatible server)
 *
 * Unset, the first provider with credentials wins, in that order. Clients never see which one is in
 * use: they call /api/ai/* and get the same shapes back.
 */

export type Effort = "low" | "medium" | "high";

/**
 * How long one provider request may take, per attempt, instead of the SDKs' ten-minute default: an
 * answer streams for at most two minutes, a document three, and a long one (an audio overview's
 * script) six. The SDKs retry an answer or a document twice, a long request once
 * (`providerRetries`), so even a long one gives up well within a Studio item's 20-minute claim.
 */
export const providerTimeouts = { answer: 120_000, document: 180_000, long: 360_000 } as const;

/** Retries the SDK makes after a failed attempt that took (at most) `timeoutMs`. */
export function providerRetries(timeoutMs: number): number {
  return timeoutMs > providerTimeouts.document ? 1 : 2;
}
export type Usage = { input: number; output: number };
export type ChatTurn = { role: "user" | "assistant"; content: string };

export type AnswerRequest = {
  system: string;
  sources: string;
  history: ChatTurn[];
  question: string;
  onText?: (text: string) => void;
  effort?: Effort;
  /** Stops the call, as when the worker shuts down. */
  signal?: AbortSignal;
  /** Per attempt; `providerTimeouts.answer` when not given. */
  timeoutMs?: number;
  /** The feature asking, for metrics and logs (`ask`, `summary`, …). */
  feature?: string;
};

export type StructuredRequest<Schema extends z.ZodType> = {
  schema: Schema;
  /** A short identifier for the schema, used by providers that name their response formats. */
  name?: string;
  system: string;
  sources: string;
  instruction: string;
  effort?: Effort;
  /** Stops the call, as when the worker shuts down. */
  signal?: AbortSignal;
  /** Per attempt; `providerTimeouts.document` when not given. */
  timeoutMs?: number;
  /** The feature asking, for metrics and logs (`summary`, `studio`, `translation`, …). */
  feature?: string;
};

export interface TextProvider {
  readonly id: TextProviderId;
  readonly model: string;
  streamAnswer(request: AnswerRequest): Promise<{ text: string; usage: Usage }>;
  generateStructured<Schema extends z.ZodType>(request: StructuredRequest<Schema>): Promise<{ value: z.infer<Schema>; usage: Usage }>;
}

/** The model declined the request. It is shown as such, and not charged. */
export class AiRefusalError extends Error {
  constructor() {
    super("The assistant declined to answer this. Nothing was charged.");
    this.name = "AiRefusalError";
  }
}

/**
 * Why a provider call failed: it timed out, couldn't be reached, was rate limited (`busy`), or
 * failed on its side (`server`), all of which mean the provider is down or overloaded rather than
 * anything wrong with the request; or its credentials were refused, the answer was unusable
 * (`incomplete`), none is set up, or anything else (`failed`).
 */
export type AiProviderFailure = "timeout" | "unreachable" | "busy" | "server" | "credentials" | "incomplete" | "unconfigured" | "failed";

/** The provider failed or answered with nothing usable. Not charged. */
export class AiProviderError extends Error {
  constructor(message: string, readonly reason: AiProviderFailure = "failed") {
    super(message);
    this.name = "AiProviderError";
  }

  /** The provider is down or overloaded: the same request may well succeed later. */
  get providerDown(): boolean {
    return this.reason === "timeout" || this.reason === "unreachable" || this.reason === "busy" || this.reason === "server";
  }
}

export function textConfigured(): boolean {
  return selectedTextProvider() !== null;
}

let provider: TextProvider | null = null;
let override: TextProvider | null = null;

/** For tests: use this provider instead of the configured one. */
export function setTextProvider(replacement: TextProvider | null): void {
  override = replacement;
}

async function textProvider(): Promise<TextProvider> {
  if (override) return override;
  const id = selectedTextProvider();
  if (!id) throw new AiProviderError("No AI provider is set up on this instance.", "unconfigured");
  if (provider?.id !== id) {
    provider = id === "anthropic"
      ? new (await import("@/lib/ai/providers/anthropic")).AnthropicTextProvider()
      : new (await import("@/lib/ai/providers/openai")).OpenAITextProvider(id);
  }
  return provider;
}

/** The provider and model answering right now, for logs and the admin page. */
export async function describeTextProvider(): Promise<{ id: TextProviderId; model: string } | null> {
  if (!textConfigured() && !override) return null;
  const current = await textProvider();
  return { id: current.id, model: current.model };
}

/**
 * A grounded conversation turn, streamed. The sources come first so providers that cache prompts
 * reuse them for every follow-up question in a thread.
 */
export async function streamAnswer(request: AnswerRequest): Promise<{ text: string; usage: Usage }> {
  return measured(request.feature, request.timeoutMs ?? providerTimeouts.answer, async (provider) => provider.streamAnswer(request));
}

/** A document in the shape of a zod schema, written from the sources. */
export async function generateStructured<Schema extends z.ZodType>(request: StructuredRequest<Schema>): Promise<{ value: z.infer<Schema>; usage: Usage }> {
  return measured(request.feature, request.timeoutMs ?? providerTimeouts.document, async (provider) => provider.generateStructured(request));
}

export type AiCallOutcome = "ok" | "refused" | "failed" | "timeout";

/** What a provider call came to, for `wallaby_ai_calls_total`. */
export function aiCallOutcome(error: unknown): AiCallOutcome {
  if (error instanceof AiRefusalError) return "refused";
  return error instanceof AiProviderError && error.reason === "timeout" ? "timeout" : "failed";
}

/**
 * Counts one provider call and the tokens it reported, and logs its latency: `ai.call` at debug,
 * `ai.call_timed_out` and `ai.call_failed` at warn.
 */
async function measured<Result extends { usage: Usage }>(feature = "other", timeoutMs: number, call: (provider: TextProvider) => Promise<Result>): Promise<Result> {
  const started = performance.now();
  let provider: TextProvider | undefined;
  try {
    provider = await textProvider();
    const result = await call(provider);
    aiCalls.inc({ feature, outcome: "ok" });
    aiTokens.inc({ feature, direction: "input" }, result.usage.input);
    aiTokens.inc({ feature, direction: "output" }, result.usage.output);
    log("debug", "ai.call", { feature, provider: provider.id, durationMs: Math.round(performance.now() - started), inputTokens: result.usage.input, outputTokens: result.usage.output });
    return result;
  } catch (error) {
    const outcome = aiCallOutcome(error);
    aiCalls.inc({ feature, outcome });
    const fields = { feature, provider: provider?.id, durationMs: Math.round(performance.now() - started), timeoutMs, reason: error instanceof AiProviderError ? error.reason : undefined };
    if (outcome === "timeout") log("warn", "ai.call_timed_out", fields);
    else if (outcome === "failed") log("warn", "ai.call_failed", fields, error);
    else log("debug", "ai.call_refused", fields);
    throw error;
  }
}
