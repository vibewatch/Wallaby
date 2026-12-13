import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

/**
 * The only module that talks to Claude. Credentials come from the environment the SDK reads:
 * ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN with ANTHROPIC_BASE_URL for a gateway.
 */
export function claudeConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim() || process.env.ANTHROPIC_AUTH_TOKEN?.trim());
}

export function claudeModel(): string {
  return process.env.WALLABY_AI_MODEL?.trim() || "claude-opus-5-5";
}

/** Server-side fallback reruns a declined request on another model; some gateways reject the parameter. */
function fallbackParameters(): { betas?: Anthropic.Beta.AnthropicBeta[]; fallbacks?: "default" } {
  const disabled = ["0", "false", "no", "off"].includes(process.env.WALLABY_AI_FALLBACKS?.trim().toLowerCase() ?? "");
  return disabled ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  client ??= new Anthropic({ maxRetries: 2 });
  return client;
}

/** For tests: replace the client. */
export function setClaudeClient(replacement: Anthropic | null): void {
  client = replacement;
}

export type Effort = "low" | "medium" | "high";
export type Usage = { input: number; output: number };

/** Claude declined the request. It is shown as such, and not charged. */
export class AiRefusalError extends Error {
  constructor() {
    super("The assistant declined to answer this. Nothing was charged.");
    this.name = "AiRefusalError";
  }
}

/** The provider failed or answered with nothing usable. Not charged. */
export class AiProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiProviderError";
  }
}

function usageOf(usage: Anthropic.Beta.BetaUsage): Usage {
  return { input: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens };
}

function describeFailure(error: unknown): AiProviderError {
  if (error instanceof Anthropic.RateLimitError) return new AiProviderError("The assistant is busy right now. Try again in a minute.");
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new AiProviderError("The assistant's credentials were refused. Ask your administrator to check the AI settings.");
  if (error instanceof Anthropic.APIConnectionError) return new AiProviderError("The assistant could not be reached. Try again shortly.");
  if (error instanceof Anthropic.APIError) return new AiProviderError(`The assistant failed (${error.status ?? "error"}). Try again shortly.`);
  return new AiProviderError(error instanceof Error ? error.message : "The assistant failed");
}

/**
 * A grounded conversation turn, streamed. The sources sit first and are cached, so every follow-up
 * question in a thread reuses them.
 */
export async function streamAnswer(options: {
  system: string;
  sources: string;
  history: { role: "user" | "assistant"; content: string }[];
  question: string;
  onText?: (text: string) => void;
  effort?: Effort;
}): Promise<{ text: string; usage: Usage }> {
  const [first, ...rest] = [...options.history, { role: "user" as const, content: options.question }];
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: [{ type: "text", text: options.sources, cache_control: { type: "ephemeral" } }, { type: "text", text: first.content }] },
    ...rest.map((message) => ({ role: message.role, content: message.content })),
  ];
  try {
    const stream = anthropic().beta.messages.stream({
      model: claudeModel(),
      max_tokens: 16_000,
      system: options.system,
      output_config: { effort: options.effort ?? "low" },
      messages,
      ...fallbackParameters(),
    });
    if (options.onText) stream.on("text", options.onText);
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") throw new AiRefusalError();
    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
    if (!text) throw new AiProviderError("The assistant returned an empty answer. Try asking again.");
    return { text, usage: usageOf(message.usage) };
  } catch (error) {
    if (error instanceof AiRefusalError || error instanceof AiProviderError) throw error;
    throw describeFailure(error);
  }
}

/** A document in the shape of a zod schema, written from the sources. */
export async function generateStructured<Schema extends z.ZodType>(options: {
  schema: Schema;
  system: string;
  sources: string;
  instruction: string;
  effort?: Effort;
}): Promise<{ value: z.infer<Schema>; usage: Usage }> {
  try {
    const message = await anthropic().beta.messages.parse({
      model: claudeModel(),
      max_tokens: 16_000,
      system: options.system,
      output_config: { effort: options.effort ?? "medium", format: betaZodOutputFormat(options.schema) },
      messages: [{ role: "user", content: [{ type: "text", text: options.sources }, { type: "text", text: options.instruction }] }],
      ...fallbackParameters(),
    });
    if (message.stop_reason === "refusal") throw new AiRefusalError();
    if (message.stop_reason === "max_tokens" || message.parsed_output == null) throw new AiProviderError("The assistant's document came back incomplete. Try again.");
    return { value: message.parsed_output as z.infer<Schema>, usage: usageOf(message.usage) };
  } catch (error) {
    if (error instanceof AiRefusalError || error instanceof AiProviderError) throw error;
    throw describeFailure(error);
  }
}
