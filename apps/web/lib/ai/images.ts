import sharp from "sharp";

import { azureAccessToken } from "@/lib/ai/azure-auth";

/**
 * Image generation through an OpenAI-style endpoint: Azure AI Foundry's MAI image models
 * (`…/mai/v1/images/generations`) or an Azure OpenAI image deployment.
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

export type ImageFetch = (url: string | URL, init: RequestInit) => Promise<Response>;

export function imageRequestBody(settings: ImageSettings, prompt: string): Record<string, unknown> {
  // MAI models take pixel dimensions; OpenAI-style deployments take a size string.
  return settings.endpoint.pathname.includes("/mai/")
    ? { model: settings.model, prompt, width: settings.width, height: settings.height }
    : { model: settings.model, prompt, size: `${settings.width}x${settings.height}`, n: 1 };
}

/** Generates one image and returns it as WebP, at most 1,600 pixels wide. */
export async function generateImage(settings: ImageSettings, prompt: string, fetcher: ImageFetch = fetch): Promise<{ image: Buffer; width: number; height: number }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (settings.key) headers["api-key"] = settings.key;
  else headers.Authorization = `Bearer ${await azureAccessToken()}`;
  const response = await fetcher(settings.endpoint, { method: "POST", headers, body: JSON.stringify(imageRequestBody(settings, prompt)), signal: AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new ImageError(response.status === 401 || response.status === 403 ? "The image service refused Wallaby's credentials" : response.status === 400 ? "The image service declined this illustration" : `The image service failed (HTTP ${response.status})`);
  }
  const body = await response.json().catch(() => null) as { data?: { b64_json?: string }[] } | null;
  const encoded = body?.data?.[0]?.b64_json;
  if (!encoded) throw new ImageError("The image service returned no image");
  const pipeline = sharp(Buffer.from(encoded, "base64"), { limitInputPixels: 40_000_000 }).resize({ width: 1600, withoutEnlargement: true });
  const { data, info } = await pipeline.webp({ quality: 84 }).toBuffer({ resolveWithObject: true });
  return { image: data, width: info.width, height: info.height };
}
