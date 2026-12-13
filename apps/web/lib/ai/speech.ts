import { azureAccessToken } from "@/lib/ai/azure-auth";

/**
 * Azure Speech text-to-speech over REST with SSML. Audio is constant-bitrate MP3, so a clip's
 * length follows from its size, and clips concatenate into one playable file.
 */
const outputFormat = "audio-24khz-96kbitrate-mono-mp3";
const bitsPerMillisecond = 96;
/** Characters of text in one request, well inside the service's limits. */
const requestCharacters = 3_000;
export const maximumNarrationCharacters = 150_000;

export type SpeechSettings = { region: string; key?: string; resourceId?: string; narrator: string; hostA: string; hostB: string; language: string };

export function speechSettings(): SpeechSettings | null {
  const region = process.env.AZURE_SPEECH_REGION?.trim();
  const key = process.env.AZURE_SPEECH_KEY?.trim() || undefined;
  const resourceId = process.env.AZURE_SPEECH_RESOURCE_ID?.trim() || undefined;
  if (!region || (!key && !resourceId)) return null;
  return {
    region,
    key,
    resourceId,
    narrator: process.env.WALLABY_VOICE_NARRATOR?.trim() || "en-US-AvaMultilingualNeural",
    hostA: process.env.WALLABY_VOICE_HOST_A?.trim() || "en-US-AndrewMultilingualNeural",
    hostB: process.env.WALLABY_VOICE_HOST_B?.trim() || "en-US-AvaMultilingualNeural",
    language: process.env.WALLABY_VOICE_LANGUAGE?.trim() || "en-US",
  };
}

export function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")
    // Characters XML 1.0 forbids would make the whole request invalid.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");
}

export type Utterance = { voice: string; text: string; pauseMs?: number };

export function ssml(utterances: Utterance[], language: string): string {
  const body = utterances.map(({ voice, text, pauseMs }) => `<voice name="${escapeXml(voice)}">${escapeXml(text)}${pauseMs ? `<break time="${pauseMs}ms"/>` : ""}</voice>`).join("");
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(language)}">${body}</speak>`;
}

export function mp3DurationMs(bytes: number): number {
  return Math.round(bytes / (bitsPerMillisecond / 8));
}

export type SpeechFetch = (url: string, init: RequestInit) => Promise<Response>;

async function authorization(settings: SpeechSettings): Promise<Record<string, string>> {
  if (settings.key) return { "Ocp-Apim-Subscription-Key": settings.key };
  return { Authorization: `Bearer aad#${settings.resourceId}#${await azureAccessToken()}` };
}

export class SpeechError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechError";
  }
}

/** One synthesis request, retried when the service is busy. */
export async function synthesize(settings: SpeechSettings, document: string, fetcher: SpeechFetch = fetch): Promise<Buffer> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetcher(`https://${settings.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: { ...(await authorization(settings)), "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": outputFormat, "User-Agent": "wallaby" },
      body: document,
      signal: AbortSignal.timeout(120_000),
    });
    if (response.ok) {
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length) throw new SpeechError("The voice service returned no audio");
      return audio;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** attempt));
      continue;
    }
    throw new SpeechError(response.status === 401 || response.status === 403 ? "The voice service refused Wallaby's credentials" : `The voice service failed (HTTP ${response.status})`);
  }
}

/** Splits text longer than one request at sentence boundaries. */
export function splitForSpeech(text: string, limit = requestCharacters): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let current = "";
  for (const sentence of text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text]) {
    if (current && current.length + sentence.length > limit) { parts.push(current.trim()); current = ""; }
    if (sentence.length > limit) {
      for (let index = 0; index < sentence.length; index += limit) parts.push(sentence.slice(index, index + limit).trim());
    } else current += sentence;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter(Boolean);
}

async function mapInOrder<T, R>(items: T[], concurrency: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

export type Narration = { audio: Buffer; durationMs: number; timeline: { index: number; startMs: number; endMs: number }[] };

/**
 * Reads paragraphs aloud. Each paragraph is its own clip, so the timeline says exactly when each
 * one starts; the reader highlights the paragraph being read.
 */
export async function narrate(settings: SpeechSettings, paragraphs: string[], fetcher: SpeechFetch = fetch): Promise<Narration> {
  const clips = await mapInOrder(paragraphs, 4, async (paragraph) => {
    const parts = splitForSpeech(paragraph);
    const audio = await Promise.all(parts.map((part, index) => synthesize(settings, ssml([{ voice: settings.narrator, text: part, pauseMs: index === parts.length - 1 ? 450 : 0 }], settings.language), fetcher)));
    return Buffer.concat(audio);
  });
  const timeline: Narration["timeline"] = [];
  let position = 0;
  clips.forEach((clip, index) => {
    const duration = mp3DurationMs(clip.length);
    timeline.push({ index, startMs: position, endMs: position + duration });
    position += duration;
  });
  return { audio: Buffer.concat(clips), durationMs: position, timeline };
}

/** A two-voice conversation, synthesized a few turns per request and joined in order. */
export async function performConversation(settings: SpeechSettings, segments: { speaker: "host" | "guest"; text: string }[], fetcher: SpeechFetch = fetch): Promise<{ audio: Buffer; durationMs: number }> {
  const batches: Utterance[][] = [];
  let batch: Utterance[] = [];
  let size = 0;
  for (const segment of segments) {
    for (const text of splitForSpeech(segment.text.trim())) {
      if (batch.length && size + text.length > requestCharacters) { batches.push(batch); batch = []; size = 0; }
      batch.push({ voice: segment.speaker === "host" ? settings.hostA : settings.hostB, text, pauseMs: 250 });
      size += text.length;
    }
  }
  if (batch.length) batches.push(batch);
  const clips = await mapInOrder(batches, 3, (utterances) => synthesize(settings, ssml(utterances, settings.language), fetcher));
  const audio = Buffer.concat(clips);
  return { audio, durationMs: mp3DurationMs(audio.length) };
}
