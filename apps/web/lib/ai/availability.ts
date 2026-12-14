import { existsSync } from "node:fs";
import path from "node:path";

import type { AiFeature } from "@/lib/billing/plans";
import { textConfigured } from "@/lib/ai/llm";
import { imageSettings } from "@/lib/ai/images";

/** The on-device voice model and its config, put in public/ by scripts/fetch-tts-assets.mjs at build time. */
export const onDeviceVoiceDirectory = path.join(process.cwd(), "public", "tts", "paradee-8m-v1.3");
const voiceModel = path.join(onDeviceVoiceDirectory, "paradee_int8.onnx");
let voiceInstalled: boolean | null = null;

/** For tests, which run outside the app directory: pretend the model is (or is not) installed. */
export function setOnDeviceVoiceInstalled(installed: boolean | null): void {
  voiceInstalled = installed;
}

/** Whether this server can hand browsers the on-device voice. Checked once; the file ships with the build. */
export function onDeviceVoiceInstalled(): boolean {
  voiceInstalled ??= existsSync(voiceModel);
  return voiceInstalled;
}

/**
 * Which features this instance can run. Text features need a text provider and illustrations an
 * image provider too; the natural voice runs in the reader's browser, so it needs only the model
 * files, and audio overviews and daily briefings need both a provider (for the script) and the voice.
 */
export function availableFeatures(): Record<AiFeature, boolean> {
  const text = textConfigured();
  const voice = onDeviceVoiceInstalled();
  return {
    summary: text,
    ask: text,
    library_ask: text,
    studio: text,
    translation: text,
    narration: voice,
    audio_overview: text && voice,
    briefing: text && voice,
    illustration: text && Boolean(imageSettings()),
  };
}
