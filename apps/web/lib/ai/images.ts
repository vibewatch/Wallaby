import sharp from "sharp";

import { azureAccessToken } from "@/lib/ai/azure-auth";
import { log } from "@/lib/log";
import { aiCalls } from "@/lib/metrics";

/**
 * Image generation through an OpenAI-style endpoint: Azure AI Foundry's MAI image models
 * (`…/mai/v1/images/generations`), an Azure OpenAI image deployment, or OpenAI itself
 * (`https://api.openai.com/v1/images/generations`). Azure endpoints take WALLABY_IMAGE_API_KEY as
 * an `api-key` header, or Microsoft Entra ID without one; others take the key as a bearer token.
 */
export type ImageSettings = { endpoint: URL; model: string; key?: string; width: number; height: number };

export function imageSettings(): ImageSettings | null {
  const endpoint = process.env.WALLABY_IMAGE_ENDPOINT?.trim();
  const model = process.env.WALLABY_IMAGE_MODEL?.trim();
  if (!endpoint || !model) return null;
  let url: URL;
  try { url = new URL(endpoint); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const [width, height] = (process.env.WALLABY_IMAGE_SIZE?.trim() || "1536x1024").split("x").map(Number);
  return { endpoint: url, model, key: process.env.WALLABY_IMAGE_API_KEY?.trim() || undefined, width: width || 1536, height: height || 1024 };
}

export class ImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageError";
  }
}

function isAzure(endpoint: URL): boolean {
  return endpoint.hostname.endsWith(".azure.com");
}

export async function imageAuthorization(settings: ImageSettings): Promise<Record<string, string>> {
  if (settings.key) return isAzure(settings.endpoint) ? { "api-key": settings.key } : { Authorization: `Bearer ${settings.key}` };
  return { Authorization: `Bearer ${await azureAccessToken()}` };
}

export type ImageFetch = (url: string | URL, init: RequestInit) => Promise<Response>;

export function imageRequestBody(settings: ImageSettings, prompt: string): Record<string, unknown> {
  // MAI models take pixel dimensions; OpenAI-style deployments take a size string.
  return settings.endpoint.pathname.includes("/mai/")
    ? { model: settings.model, prompt, width: settings.width, height: settings.height }
    : { model: settings.model, prompt, size: `${settings.width}x${settings.height}`, n: 1 };
}

/** Generates one image and returns it as WebP, at most 1,600 pixels wide. Counted as the `illustration_image` feature's AI call. */
export async function generateImage(settings: ImageSettings, prompt: string, fetcher: ImageFetch = fetch, { signal }: { signal?: AbortSignal } = {}): Promise<{ image: Buffer; width: number; height: number }> {
  const started = performance.now();
  const feature = "illustration_image";
  try {
    const image = await requestImage(settings, prompt, fetcher, signal);
    aiCalls.inc({ feature, outcome: "ok" });
    log("debug", "ai.call", { feature, durationMs: Math.round(performance.now() - started) });
    return image;
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const refused = error instanceof ImageError && error.message === declinedMessage;
    aiCalls.inc({ feature, outcome: timedOut ? "timeout" : refused ? "refused" : "failed" });
    if (!refused) log("warn", timedOut ? "ai.call_timed_out" : "ai.call_failed", { feature, durationMs: Math.round(performance.now() - started) }, error);
    throw error;
  }
}

const declinedMessage = "The image service declined this illustration";

async function requestImage(settings: ImageSettings, prompt: string, fetcher: ImageFetch, signal: AbortSignal | undefined): Promise<{ image: Buffer; width: number; height: number }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  Object.assign(headers, await imageAuthorization(settings));
  const response = await fetcher(settings.endpoint, { method: "POST", headers, body: JSON.stringify(imageRequestBody(settings, prompt)), signal: signal ? AbortSignal.any([AbortSignal.timeout(180_000), signal]) : AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new ImageError(response.status === 401 || response.status === 403 ? "The image service refused Wallaby's credentials" : response.status === 400 ? declinedMessage : `The image service failed (HTTP ${response.status})`);
  }
  const body = await response.json().catch(() => null) as { data?: { b64_json?: string }[] } | null;
  const encoded = body?.data?.[0]?.b64_json;
  if (!encoded) throw new ImageError("The image service returned no image");
  const pipeline = sharp(Buffer.from(encoded, "base64"), { limitInputPixels: 40_000_000 }).resize({ width: 1600, withoutEnlargement: true });
  const { data, info } = await pipeline.webp({ quality: 84 }).toBuffer({ resolveWithObject: true });
  return { image: data, width: info.width, height: info.height };
}
