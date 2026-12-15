import OpenAI from "openai";
import { ContentFilterFinishReasonError, LengthFinishReasonError } from "openai/core/error";
import { zodResponseFormat } from "openai/helpers/zod";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { z } from "zod";

import { azureAccessToken } from "@/lib/ai/azure-auth";
import { AiProviderError, AiRefusalError, providerRetries, providerTimeouts, type AnswerRequest, type StructuredRequest, type TextProvider, type Usage } from "@/lib/ai/llm";

/**
 * OpenAI's Chat Completions API, which also serves Azure OpenAI (through its v1 endpoint) and the
 * many servers that speak the same protocol (vLLM, Ollama, LiteLLM, and others).
 *
 *   openai        OPENAI_API_KEY, WALLABY_AI_MODEL, and OPENAI_BASE_URL for a compatible server
 *   azure-openai  AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_DEPLOYMENT (or WALLABY_AI_MODEL), and
 *                 AZURE_OPENAI_API_KEY; without a key, Microsoft Entra ID through azure-auth
 *
 * Set WALLABY_AI_REASONING=on for reasoning models, so each feature's effort is sent as
 * `reasoning_effort`; other models reject the parameter.
 */
type Environment = Record<string, string | undefined>;
const value = (env: Environment, name: string) => env[name]?.trim() || "";

export function openAIClientOptions(kind: "openai" | "azure-openai", env: Environment = process.env): { options: ConstructorParameters<typeof OpenAI>[0]; model: string } {
  if (kind === "azure-openai") {
    const endpoint = value(env, "AZURE_OPENAI_ENDPOINT").replace(/\/+$/, "").replace(/\/openai(\/v1)?$/, "");
    const key = value(env, "AZURE_OPENAI_API_KEY");
    return {
      options: { baseURL: `${endpoint}/openai/v1/`, apiKey: key || (() => azureAccessToken()), maxRetries: 2, timeout: providerTimeouts.document },
      model: value(env, "AZURE_OPENAI_DEPLOYMENT") || value(env, "WALLABY_AI_MODEL"),
    };
  }
  return {
    options: { apiKey: value(env, "OPENAI_API_KEY"), baseURL: value(env, "OPENAI_BASE_URL") || undefined, maxRetries: 2, timeout: providerTimeouts.document },
    model: value(env, "WALLABY_AI_MODEL"),
  };
}

const requestOptions = (signal: AbortSignal | undefined, timeout: number) => ({ signal, timeout, maxRetries: providerRetries(timeout) });

function usageOf(usage: OpenAI.CompletionUsage | null | undefined): Usage {
  return { input: usage?.prompt_tokens ?? 0, output: usage?.completion_tokens ?? 0 };
}

function describeFailure(error: unknown): Error {
  if (error instanceof AiProviderError || error instanceof AiRefusalError) return error;
  if (error instanceof ContentFilterFinishReasonError) return new AiRefusalError();
  if (error instanceof LengthFinishReasonError) return new AiProviderError("The assistant's document came back incomplete. Try again.", "incomplete");
  if (error instanceof OpenAI.RateLimitError) return new AiProviderError("The assistant is busy right now. Try again in a minute.", "busy");
  if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) return new AiProviderError("The assistant's credentials were refused. Ask your administrator to check the AI settings.", "credentials");
  if (error instanceof OpenAI.APIConnectionTimeoutError) return new AiProviderError("The assistant took too long to answer. Try again shortly.", "timeout");
  if (error instanceof OpenAI.APIConnectionError) return new AiProviderError("The assistant could not be reached. Try again shortly.", "unreachable");
  // Azure OpenAI rejects prompts its content filter flags with a 400 naming the filter.
  if (error instanceof OpenAI.BadRequestError && /content_filter|content management policy/i.test(error.message)) return new AiRefusalError();
  if (error instanceof OpenAI.APIError) return new AiProviderError(`The assistant failed (${error.status ?? "error"}). Try again shortly.`, typeof error.status === "number" && error.status >= 500 ? "server" : "failed");
  return new AiProviderError(error instanceof Error ? error.message : "The assistant failed");
}

export class OpenAITextProvider implements TextProvider {
  readonly id: "openai" | "azure-openai";
  readonly model: string;
  private readonly client: OpenAI;
  private readonly reasoning: boolean;

  constructor(kind: "openai" | "azure-openai", client?: OpenAI, env: Environment = process.env) {
    const { options, model } = openAIClientOptions(kind, env);
    this.id = kind;
    this.model = model;
    this.client = client ?? new OpenAI(options);
    this.reasoning = ["1", "true", "yes", "on"].includes(value(env, "WALLABY_AI_REASONING").toLowerCase());
  }

  private effort(effort: AnswerRequest["effort"]) {
    return this.reasoning ? { reasoning_effort: effort } : {};
  }

  async streamAnswer(request: AnswerRequest): Promise<{ text: string; usage: Usage }> {
    const [first, ...rest] = [...request.history, { role: "user" as const, content: request.question }];
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: request.system },
      // Sources first and unchanged across turns, so automatic prompt caching reuses them.
      { role: "user", content: [{ type: "text", text: request.sources }, { type: "text", text: first.content }] },
      ...rest.map((message) => ({ role: message.role, content: message.content })),
    ];
    try {
      const stream = await this.client.chat.completions.create({
        model: this.model,
        messages,
        stream: true,
        stream_options: { include_usage: true },
        ...this.effort(request.effort ?? "low"),
      }, requestOptions(request.signal, request.timeoutMs ?? providerTimeouts.answer));
      let text = "";
      let usage: Usage = { input: 0, output: 0 };
      let finish: string | null = null;
      let refused = false;
      for await (const chunk of stream) {
        if (chunk.usage) usage = usageOf(chunk.usage);
        const choice = chunk.choices[0];
        if (!choice) continue;
        if (choice.delta?.refusal) refused = true;
        const delta = choice.delta?.content;
        if (delta) {
          text += delta;
          request.onText?.(delta);
        }
        finish = choice.finish_reason ?? finish;
      }
      if (refused || finish === "content_filter") throw new AiRefusalError();
      const answer = text.trim();
      if (!answer) throw new AiProviderError("The assistant returned an empty answer. Try asking again.", "incomplete");
      return { text: answer, usage };
    } catch (error) {
      throw describeFailure(error);
    }
  }

  async generateStructured<Schema extends z.ZodType>(request: StructuredRequest<Schema>): Promise<{ value: z.infer<Schema>; usage: Usage }> {
    try {
      const completion = await this.client.chat.completions.parse({
        model: this.model,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: [{ type: "text", text: request.sources }, { type: "text", text: request.instruction }] },
        ],
        response_format: zodResponseFormat(request.schema, request.name ?? "document"),
        ...this.effort(request.effort ?? "medium"),
      }, requestOptions(request.signal, request.timeoutMs ?? providerTimeouts.document));
      const choice = completion.choices[0];
      if (choice?.message.refusal || choice?.finish_reason === "content_filter") throw new AiRefusalError();
      if (!choice || choice.finish_reason === "length" || choice.message.parsed == null) throw new AiProviderError("The assistant's document came back incomplete. Try again.", "incomplete");
      return { value: choice.message.parsed as z.infer<Schema>, usage: usageOf(completion.usage) };
    } catch (error) {
      throw describeFailure(error);
    }
  }
}
