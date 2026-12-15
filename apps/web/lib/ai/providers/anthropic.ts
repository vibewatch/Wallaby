import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

import { AiProviderError, AiRefusalError, providerRetries, providerTimeouts, type AnswerRequest, type StructuredRequest, type TextProvider, type Usage } from "@/lib/ai/llm";

/**
 * Claude through the official SDK. Credentials come from the environment the SDK reads:
 * ANTHROPIC_API_KEY, or ANTHROPIC_AUTH_TOKEN with ANTHROPIC_BASE_URL for a gateway.
 */
const defaultAnthropicModel = "claude-opus-5-5";

/** Server-side fallback reruns a declined request on another model; some gateways reject the parameter. */
function fallbackParameters(): { betas?: Anthropic.Beta.AnthropicBeta[]; fallbacks?: "default" } {
  const disabled = ["0", "false", "no", "off"].includes(process.env.WALLABY_AI_FALLBACKS?.trim().toLowerCase() ?? "");
  return disabled ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}

const requestOptions = (signal: AbortSignal | undefined, timeout: number) => ({ signal, timeout, maxRetries: providerRetries(timeout) });

function usageOf(usage: Anthropic.Beta.BetaUsage): Usage {
  return { input: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens };
}

function describeFailure(error: unknown): AiProviderError {
  if (error instanceof AiProviderError) return error;
  if (error instanceof Anthropic.RateLimitError) return new AiProviderError("The assistant is busy right now. Try again in a minute.", "busy");
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new AiProviderError("The assistant's credentials were refused. Ask your administrator to check the AI settings.", "credentials");
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new AiProviderError("The assistant took too long to answer. Try again shortly.", "timeout");
  if (error instanceof Anthropic.APIConnectionError) return new AiProviderError("The assistant could not be reached. Try again shortly.", "unreachable");
  // 529: overloaded.
  if (error instanceof Anthropic.APIError) return new AiProviderError(`The assistant failed (${error.status ?? "error"}). Try again shortly.`, typeof error.status === "number" && error.status >= 500 ? "server" : "failed");
  return new AiProviderError(error instanceof Error ? error.message : "The assistant failed");
}

export class AnthropicTextProvider implements TextProvider {
  readonly id = "anthropic" as const;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(client: Anthropic = new Anthropic({ maxRetries: 2, timeout: providerTimeouts.document }), model = process.env.WALLABY_AI_MODEL?.trim() || defaultAnthropicModel) {
    this.client = client;
    this.model = model;
  }

  async streamAnswer(request: AnswerRequest): Promise<{ text: string; usage: Usage }> {
    const [first, ...rest] = [...request.history, { role: "user" as const, content: request.question }];
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: [{ type: "text", text: request.sources, cache_control: { type: "ephemeral" } }, { type: "text", text: first.content }] },
      ...rest.map((message) => ({ role: message.role, content: message.content })),
    ];
    try {
      const stream = this.client.beta.messages.stream({
        model: this.model,
        max_tokens: 16_000,
        system: request.system,
        output_config: { effort: request.effort ?? "low" },
        messages,
        ...fallbackParameters(),
      }, requestOptions(request.signal, request.timeoutMs ?? providerTimeouts.answer));
      if (request.onText) stream.on("text", request.onText);
      const message = await stream.finalMessage();
      if (message.stop_reason === "refusal") throw new AiRefusalError();
      const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("").trim();
      if (!text) throw new AiProviderError("The assistant returned an empty answer. Try asking again.", "incomplete");
      return { text, usage: usageOf(message.usage) };
    } catch (error) {
      if (error instanceof AiRefusalError) throw error;
      throw describeFailure(error);
    }
  }

  async generateStructured<Schema extends z.ZodType>(request: StructuredRequest<Schema>): Promise<{ value: z.infer<Schema>; usage: Usage }> {
    try {
      const message = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16_000,
        system: request.system,
        output_config: { effort: request.effort ?? "medium", format: betaZodOutputFormat(request.schema) },
        messages: [{ role: "user", content: [{ type: "text", text: request.sources }, { type: "text", text: request.instruction }] }],
        ...fallbackParameters(),
      }, requestOptions(request.signal, request.timeoutMs ?? providerTimeouts.document));
      if (message.stop_reason === "refusal") throw new AiRefusalError();
      if (message.stop_reason === "max_tokens" || message.parsed_output == null) throw new AiProviderError("The assistant's document came back incomplete. Try again.", "incomplete");
      return { value: message.parsed_output as z.infer<Schema>, usage: usageOf(message.usage) };
    } catch (error) {
      if (error instanceof AiRefusalError) throw error;
      throw describeFailure(error);
    }
  }
}
