import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AiProviderError, AiRefusalError, providerTimeouts } from "@/lib/ai/llm";
import { selectedTextProvider } from "@/lib/ai/provider-selection";
import { AnthropicTextProvider } from "@/lib/ai/providers/anthropic";
import { openAIClientOptions, OpenAITextProvider } from "@/lib/ai/providers/openai";

describe("choosing a text provider", () => {
  it("uses the named provider only when it is complete", () => {
    expect(selectedTextProvider({ WALLABY_AI_PROVIDER: "azure-openai", AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com", AZURE_OPENAI_DEPLOYMENT: "gpt" })).toBe("azure-openai");
    expect(selectedTextProvider({ WALLABY_AI_PROVIDER: "azure-openai", AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com" })).toBeNull();
    expect(selectedTextProvider({ WALLABY_AI_PROVIDER: "none", ANTHROPIC_API_KEY: "key" })).toBeNull();
    expect(selectedTextProvider({ WALLABY_AI_PROVIDER: "openai", OPENAI_API_KEY: "k", WALLABY_AI_MODEL: "m", ANTHROPIC_API_KEY: "a" })).toBe("openai");
    expect(selectedTextProvider({ WALLABY_AI_PROVIDER: "gemini", ANTHROPIC_API_KEY: "a" })).toBeNull();
  });

  it("otherwise picks the first configured, Anthropic first", () => {
    expect(selectedTextProvider({ ANTHROPIC_AUTH_TOKEN: "t", OPENAI_API_KEY: "k", WALLABY_AI_MODEL: "m" })).toBe("anthropic");
    expect(selectedTextProvider({ AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com", WALLABY_AI_MODEL: "gpt", OPENAI_API_KEY: "k" })).toBe("azure-openai");
    expect(selectedTextProvider({ OPENAI_API_KEY: "k" })).toBeNull();
    expect(selectedTextProvider({})).toBeNull();
  });
});

describe("OpenAI and Azure OpenAI clients", () => {
  it("point Azure at its v1 endpoint, with a key or a Microsoft Entra token", () => {
    const keyed = openAIClientOptions("azure-openai", { AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com/openai/v1/", AZURE_OPENAI_API_KEY: "secret", AZURE_OPENAI_DEPLOYMENT: "gpt-chat" });
    expect(keyed.options?.baseURL).toBe("https://r.openai.azure.com/openai/v1/");
    expect(keyed.options?.apiKey).toBe("secret");
    expect(keyed.model).toBe("gpt-chat");
    const entra = openAIClientOptions("azure-openai", { AZURE_OPENAI_ENDPOINT: "https://r.services.ai.azure.com", WALLABY_AI_MODEL: "gpt" });
    expect(entra.options?.baseURL).toBe("https://r.services.ai.azure.com/openai/v1/");
    expect(typeof entra.options?.apiKey).toBe("function");
  });

  it("let OpenAI-compatible servers set their own address", () => {
    const local = openAIClientOptions("openai", { OPENAI_API_KEY: "k", OPENAI_BASE_URL: "http://localhost:11434/v1", WALLABY_AI_MODEL: "llama" });
    expect(local.options?.baseURL).toBe("http://localhost:11434/v1");
    expect(local.model).toBe("llama");
  });
});

type Chunk = { choices: { delta?: { content?: string; refusal?: string }; finish_reason?: string | null }[]; usage?: { prompt_tokens: number; completion_tokens: number } };

function fakeOpenAI(options: { chunks?: Chunk[]; parsed?: unknown; refusal?: string; finish?: string; error?: Error }) {
  const requests: Record<string, unknown>[] = [];
  const requestOptions: { timeout?: number; signal?: AbortSignal }[] = [];
  const client = {
    chat: {
      completions: {
        create: async (body: Record<string, unknown>, requestOptions_: { timeout?: number; signal?: AbortSignal } = {}) => {
          requests.push(body);
          requestOptions.push(requestOptions_);
          if (options.error) throw options.error;
          return (async function* () { yield* options.chunks ?? []; })();
        },
        parse: async (body: Record<string, unknown>, requestOptions_: { timeout?: number; signal?: AbortSignal } = {}) => {
          requests.push(body);
          requestOptions.push(requestOptions_);
          if (options.error) throw options.error;
          return {
            choices: [{ finish_reason: options.finish ?? "stop", message: { parsed: options.parsed ?? null, refusal: options.refusal ?? null } }],
            usage: { prompt_tokens: 120, completion_tokens: 30 },
          };
        },
      },
    },
  };
  return { client: client as unknown as OpenAI, requests, requestOptions };
}

const env = { OPENAI_API_KEY: "k", WALLABY_AI_MODEL: "test-model" };
const answer = { system: "Be brief.", sources: "<source id=\"1\">Text</source>", history: [{ role: "user" as const, content: "Earlier?" }, { role: "assistant" as const, content: "Yes [1]." }], question: "And now?" };

describe("provider timeouts", () => {
  it("give each request an explicit timeout, longer for long documents, and pass the abort signal", async () => {
    const { client, requestOptions } = fakeOpenAI({ chunks: [{ choices: [{ delta: { content: "Yes." }, finish_reason: "stop" }] }], parsed: { title: "T" } });
    const provider = new OpenAITextProvider("openai", client, env);
    const controller = new AbortController();
    await provider.streamAnswer(answer);
    await provider.generateStructured({ schema: z.object({ title: z.string() }), system: "s", sources: "x", instruction: "i", signal: controller.signal });
    await provider.generateStructured({ schema: z.object({ title: z.string() }), system: "s", sources: "x", instruction: "i", timeoutMs: providerTimeouts.long });
    expect(requestOptions.map((options) => options.timeout)).toEqual([providerTimeouts.answer, providerTimeouts.document, providerTimeouts.long]);
    expect(requestOptions[1].signal).toBe(controller.signal);
    expect(providerTimeouts.answer).toBeLessThan(providerTimeouts.document);
    expect(openAIClientOptions("openai", env).options?.timeout).toBe(providerTimeouts.document);
  });

  it("are set on the Anthropic client too", async () => {
    const seen: { timeout?: number }[] = [];
    const fake = { beta: { messages: { parse: async (_body: unknown, options: { timeout?: number }) => {
      seen.push(options);
      return { stop_reason: "end_turn", parsed_output: { title: "T" }, usage: { input_tokens: 1, output_tokens: 1 } };
    } } } };
    await new AnthropicTextProvider(fake as never, "m").generateStructured({ schema: z.object({ title: z.string() }), system: "s", sources: "x", instruction: "i", timeoutMs: providerTimeouts.long });
    expect(seen[0].timeout).toBe(providerTimeouts.long);
  });
});

describe("the OpenAI text provider", () => {
  it("streams an answer with the sources first and reports usage", async () => {
    const { client, requests } = fakeOpenAI({ chunks: [
      { choices: [{ delta: { content: "It is " } }] },
      { choices: [{ delta: { content: "so [1]." }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 50, completion_tokens: 6 } },
    ] });
    const streamed: string[] = [];
    const result = await new OpenAITextProvider("openai", client, env).streamAnswer({ ...answer, onText: (text) => streamed.push(text) });
    expect(result).toEqual({ text: "It is so [1].", usage: { input: 50, output: 6 } });
    expect(streamed).toEqual(["It is ", "so [1]."]);
    const messages = requests[0].messages as { role: string; content: unknown }[];
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(JSON.stringify(messages[1].content)).toContain("<source id=\\\"1\\\">");
    expect(requests[0].model).toBe("test-model");
    expect(requests[0]).not.toHaveProperty("reasoning_effort");
  });

  it("sends effort only for reasoning models", async () => {
    const { client, requests } = fakeOpenAI({ chunks: [{ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }] });
    await new OpenAITextProvider("openai", client, { ...env, WALLABY_AI_REASONING: "on" }).streamAnswer(answer);
    expect(requests[0].reasoning_effort).toBe("low");
  });

  it("treats refusals and content filtering as declined, and silence as a failure", async () => {
    const refused = fakeOpenAI({ chunks: [{ choices: [{ delta: { refusal: "No." }, finish_reason: "stop" }] }] });
    await expect(new OpenAITextProvider("openai", refused.client, env).streamAnswer(answer)).rejects.toBeInstanceOf(AiRefusalError);
    const filtered = fakeOpenAI({ chunks: [{ choices: [{ delta: { content: "Par" }, finish_reason: "content_filter" }] }] });
    await expect(new OpenAITextProvider("openai", filtered.client, env).streamAnswer(answer)).rejects.toBeInstanceOf(AiRefusalError);
    const silent = fakeOpenAI({ chunks: [{ choices: [{ delta: {}, finish_reason: "stop" }] }] });
    await expect(new OpenAITextProvider("openai", silent.client, env).streamAnswer(answer)).rejects.toThrow(AiProviderError);
  });

  it("maps API failures to messages readers can act on", async () => {
    const headers = new Headers();
    const limited = fakeOpenAI({ error: new OpenAI.RateLimitError(429, undefined, "slow down", headers) });
    await expect(new OpenAITextProvider("openai", limited.client, env).streamAnswer(answer)).rejects.toThrow("busy");
    const denied = fakeOpenAI({ error: new OpenAI.AuthenticationError(401, undefined, "bad key", headers) });
    await expect(new OpenAITextProvider("azure-openai", denied.client, { AZURE_OPENAI_ENDPOINT: "https://r.openai.azure.com", AZURE_OPENAI_DEPLOYMENT: "d", AZURE_OPENAI_API_KEY: "k" }).streamAnswer(answer)).rejects.toThrow("credentials were refused");
    const flagged = fakeOpenAI({ error: new OpenAI.BadRequestError(400, { code: "content_filter" }, "The response was filtered due to the prompt triggering Azure OpenAI's content management policy", headers) });
    await expect(new OpenAITextProvider("openai", flagged.client, env).streamAnswer(answer)).rejects.toBeInstanceOf(AiRefusalError);
  });

  it("returns structured documents in the schema's shape", async () => {
    const schema = z.object({ title: z.string(), points: z.array(z.string()) });
    const { client, requests } = fakeOpenAI({ parsed: { title: "T", points: ["a"] } });
    const result = await new OpenAITextProvider("openai", client, env).generateStructured({ schema, name: "brief", system: "s", sources: "src", instruction: "Do it" });
    expect(result).toEqual({ value: { title: "T", points: ["a"] }, usage: { input: 120, output: 30 } });
    const format = requests[0].response_format as { type: string; json_schema: { name: string; strict: boolean } };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.name).toBe("brief");
    expect(format.json_schema.strict).toBe(true);
  });

  it("refuses incomplete or declined documents", async () => {
    const schema = z.object({ title: z.string() });
    const request = { schema, system: "s", sources: "src", instruction: "i" };
    await expect(new OpenAITextProvider("openai", fakeOpenAI({ refusal: "No" }).client, env).generateStructured(request)).rejects.toBeInstanceOf(AiRefusalError);
    await expect(new OpenAITextProvider("openai", fakeOpenAI({ parsed: { title: "x" }, finish: "length" }).client, env).generateStructured(request)).rejects.toThrow("incomplete");
  });
});

describe("the Anthropic text provider", () => {
  it("uses the configured model and reports refusals", async () => {
    const provider = new AnthropicTextProvider({
      beta: { messages: { parse: async () => ({ stop_reason: "refusal", parsed_output: null, usage: { input_tokens: 1, output_tokens: 0 } }) } },
    } as never, "claude-opus-5-5");
    expect(provider.model).toBe("claude-opus-5-5");
    await expect(provider.generateStructured({ schema: z.object({ a: z.string() }), system: "s", sources: "x", instruction: "y" })).rejects.toBeInstanceOf(AiRefusalError);
  });
});
