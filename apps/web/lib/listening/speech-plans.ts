/**
 * Cached speech plans. English is planned for Paradee-8M and Chinese for Kokoro v1.1-zh
 * (`speechPlanner`). Planning a paragraph runs eSpeak-NG or jieba, one chunk at a time per process, so
 * a long article (hundreds of paragraphs) takes seconds; the plan only changes with the article's
 * text, the voice, or the model. Plans are kept per entry, voice, and model with the SHA-256 of
 * the article's paragraphs: in memory for the most recent articles, and gzipped in the
 * `SpeechPlanCache` table so they survive restarts and the worker can make them ahead of time.
 * Paragraphs are planned as they are first asked for, so a paged request plans only its page.
 */
import { gunzipSync, gzipSync } from "node:zlib";

import { onDeviceVoiceDirectory } from "@/lib/ai/availability";
import { articleParagraphs } from "@/lib/ai/sources";
import { db } from "@/lib/db";
import { sha256Hex } from "@/lib/hash";
import { loadParadeeConfig, planParagraph, planVoice, planVoices, type ParadeeConfig, type PlannedParagraph, type SpeechPlanVoice } from "@/lib/ondevice-tts/speech-plan";
import { kokoroZhDownload, KOKORO_ZH_MODEL, PARADEE_MODEL, speechLanguageOf, type SpeechLanguage, type SpeechModelDownload } from "@/lib/ondevice-tts/speech-models";
import { KOKORO_SAMPLE_RATE, kokoroZhVoices, planChineseParagraph, planZhVoice } from "@/lib/ondevice-tts/zh/plan";
import { log } from "@/lib/log";

/** English plans are only valid for this model; a device with another one must not use them. */
export const speechModel = PARADEE_MODEL;

/** How one language is planned: its model, voices, and planner. Plans are only valid for `model`. */
export interface SpeechPlanner {
  language: SpeechLanguage;
  model: string;
  sampleRate: number;
  /** The voice ids a client may ask for. */
  voices: readonly string[];
  voice(id: string | null | undefined): SpeechPlanVoice;
  plan(index: number, text: string, voice: SpeechPlanVoice): Promise<PlannedParagraph>;
  /** The files a device fetches before it can speak (null when the app ships the model). */
  download(voice: SpeechPlanVoice): { model: SpeechModelDownload; voice: SpeechModelDownload; browserModel?: SpeechModelDownload } | null;
}

/** The planner for a language: Paradee-8M for English, Kokoro v1.1-zh for Chinese. */
export async function speechPlanner(language: SpeechLanguage): Promise<SpeechPlanner> {
  if (language === "zh") {
    return {
      language,
      model: KOKORO_ZH_MODEL,
      sampleRate: KOKORO_SAMPLE_RATE,
      voices: kokoroZhVoices.map((voice) => voice.id),
      voice: planZhVoice,
      plan: (index, text) => planChineseParagraph(index, text),
      download: (voice) => kokoroZhDownload(voice.id),
    };
  }
  const config = await speechConfig();
  return {
    language,
    model: PARADEE_MODEL,
    sampleRate: config.sample_rate ?? 24_000,
    voices: planVoices,
    voice: (id) => planVoice(config, id),
    plan: (index, text, voice) => planParagraph(index, text, config, voice),
    download: () => null,
  };
}

const defaultMaximumPlanBytes = 2 * 1024 * 1024;
let planByteLimit = defaultMaximumPlanBytes;

/** A whole-article plan larger than this (2 MB of JSON) is refused so the client pages instead. */
export function maximumPlanBytes(): number {
  return planByteLimit;
}

/** For tests: a smaller limit, so a small article is "too large"; null restores 2 MB. */
export function setMaximumPlanBytes(bytes: number | null): void {
  planByteLimit = bytes ?? defaultMaximumPlanBytes;
}

/** A small least-recently-used map: reading moves an item to the end, and the oldest go first. */
class LruMap<V> {
  private readonly items = new Map<string, V>();
  constructor(private readonly limit: number) {}

  get(key: string): V | undefined {
    const value = this.items.get(key);
    if (value !== undefined) {
      this.items.delete(key);
      this.items.set(key, value);
    }
    return value;
  }

  set(key: string, value: V): void {
    this.items.delete(key);
    this.items.set(key, value);
    while (this.items.size > this.limit) this.items.delete(this.items.keys().next().value!);
  }

  clear(): void {
    this.items.clear();
  }

  get size(): number {
    return this.items.size;
  }
}


export type ArticleText = { contentHash: string; paragraphs: string[] };

/** Splitting HTML into paragraphs needs a DOM; the result is remembered by the HTML's hash. */
const texts = new LruMap<ArticleText>(200);
/** Plans by entry, voice, and model; at most 200 articles. */
const plans = new LruMap<{ contentHash: string; planned: (PlannedParagraph | null)[] }>(200);

/** The article's speech paragraphs and their hash (the cache key and the ETag's basis). */
export function articleText(html: string): ArticleText {
  const key = sha256Hex(html);
  const known = texts.get(key);
  if (known) return known;
  const paragraphs = articleParagraphs(html);
  const text = { contentHash: sha256Hex(JSON.stringify(paragraphs)), paragraphs };
  texts.set(key, text);
  return text;
}

/** For tests: forget everything held in memory, as a restarted process would. */
export function clearSpeechPlanMemory(): void {
  texts.clear();
  plans.clear();
  artifactPlans.clear();
}

export function speechConfig(): Promise<ParadeeConfig> {
  return loadParadeeConfig(onDeviceVoiceDirectory);
}

/** A strong validator for one response: the same text, voice, model, and range give the same plan. */
export function speechPlanTag(contentHash: string, voice: string, range: string, model: string): string {
  return `"${sha256Hex([contentHash, voice, model, range].join("|")).slice(0, 32)}"`;
}

/** Whether an `If-None-Match` header names this ETag. */
export function matchesTag(header: string | null, tag: string): boolean {
  if (!header) return false;
  return header.split(",").map((value) => value.trim().replace(/^W\//, "")).some((value) => value === tag || value === "*");
}

export type PlanSource = "memory" | "database" | "planned";

function logTiming(fields: Record<string, unknown>): void {
  log("debug", "speech.plan", fields);
}

/**
 * The planned paragraphs `from` to `from + count` (or all of them) of an entry's article, planning
 * and storing any not planned before. Logs how long it took and where the plan came from.
 */
export async function planEntryParagraphs(
  entryId: string,
  text: ArticleText,
  planner: SpeechPlanner,
  voice: SpeechPlanVoice,
  range: { from: number; count: number } | "all",
): Promise<{ paragraphs: PlannedParagraph[]; source: PlanSource }> {
  const started = performance.now();
  const model = planner.model;
  const key = `${entryId}|${voice.id}|${model}`;
  let cached = plans.get(key);
  let source: PlanSource = "memory";
  if (!cached || cached.contentHash !== text.contentHash) {
    source = "database";
    const row = await db.speechPlanCache.findUnique({ where: { entryId_voice_model: { entryId, voice: voice.id, model } } });
    const stored = row && row.contentHash === text.contentHash ? decodePlan(row.plan, text.paragraphs.length) : null;
    // Plans unread for 30 days are pruned (lib/maintenance.ts): reading one keeps it, marked at most daily.
    if (stored && Date.now() - row!.updatedAt.getTime() > 86_400_000) {
      await db.speechPlanCache.updateMany({ where: { id: row!.id }, data: { updatedAt: new Date() } }).catch(() => {});
    }
    cached = { contentHash: text.contentHash, planned: stored ?? text.paragraphs.map(() => null) };
    if (!stored) source = "planned";
  }

  const from = range === "all" ? 0 : Math.min(range.from, text.paragraphs.length);
  const to = range === "all" ? text.paragraphs.length : Math.min(text.paragraphs.length, range.from + range.count);
  let planned = 0;
  for (let index = from; index < to; index++) {
    if (cached.planned[index]) continue;
    cached.planned[index] = await planner.plan(index, text.paragraphs[index]!, voice);
    planned += 1;
  }
  plans.set(key, cached);
  if (planned) {
    source = "planned";
    const plan = encodePlan(cached.planned);
    await db.speechPlanCache.upsert({
      where: { entryId_voice_model: { entryId, voice: voice.id, model } },
      create: { entryId, voice: voice.id, model, contentHash: text.contentHash, paragraphCount: text.paragraphs.length, plan },
      update: { contentHash: text.contentHash, paragraphCount: text.paragraphs.length, plan },
    }).catch((error: unknown) => {
      // The entry was deleted meanwhile; there is nothing to keep the plan for.
      if (!(error instanceof Error && "code" in error && (error.code === "P2003" || error.code === "P2025"))) throw error;
    });
  }
  if (source !== "memory") {
    logTiming({ entryId, voice: voice.id, model, source, paragraphs: to - from, planned, paragraphCount: text.paragraphs.length, durationMs: Math.round(performance.now() - started) });
  }
  return { paragraphs: cached.planned.slice(from, to) as PlannedParagraph[], source };
}

function encodePlan(planned: (PlannedParagraph | null)[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(gzipSync(JSON.stringify(planned)));
}

function decodePlan(plan: Uint8Array, length: number): (PlannedParagraph | null)[] | null {
  try {
    const value = JSON.parse(gunzipSync(plan).toString("utf8")) as unknown;
    return Array.isArray(value) && value.length === length ? value as (PlannedParagraph | null)[] : null;
  } catch {
    return null;
  }
}

/**
 * Plans an entry's whole article ahead of listening, as the worker does for queued entries, with
 * the model for its language (false when no model speaks it).
 */
export async function warmEntryPlan(entryId: string, voiceId?: string): Promise<boolean> {
  const entry = await db.entry.findUnique({ where: { id: entryId }, select: { id: true, content: true, language: true } });
  const language = entry ? speechLanguageOf(entry.language) : null;
  if (!entry || !language) return false;
  const planner = await speechPlanner(language);
  await planEntryParagraphs(entry.id, articleText(entry.content ?? ""), planner, planner.voice(voiceId), "all");
  return true;
}

/** The two voices of an audio overview, the same as the web podcast player. */
const podcastVoiceIds = { host: "af_heart", guest: "bm_fable" } as const;
export type PodcastSpeaker = keyof typeof podcastVoiceIds;
export type PodcastSegment = { speaker: PodcastSpeaker; text: string };

export type ArtifactSpeechPlan = {
  voices: Record<PodcastSpeaker, SpeechPlanVoice>;
  turns: { index: number; speaker: PodcastSpeaker; voice: SpeechPlanVoice; paragraph: PlannedParagraph }[];
};

const artifactPlans = new LruMap<ArtifactSpeechPlan>(50);

/** The hash an audio overview's speech plan is cached and tagged by. */
export function segmentsHash(segments: PodcastSegment[]): string {
  return sha256Hex(JSON.stringify([speechModel, segments]));
}

/** Plans every turn of an audio overview's script with its speaker's voice. */
export async function planPodcast(artifactId: string, segments: PodcastSegment[], config: ParadeeConfig): Promise<ArtifactSpeechPlan> {
  const key = `${artifactId}|${segmentsHash(segments)}`;
  const known = artifactPlans.get(key);
  if (known) return known;
  const started = performance.now();
  const voices = { host: planVoice(config, podcastVoiceIds.host), guest: planVoice(config, podcastVoiceIds.guest) };
  const turns: ArtifactSpeechPlan["turns"] = [];
  for (const [index, segment] of segments.entries()) {
    const voice = voices[segment.speaker];
    turns.push({ index, speaker: segment.speaker, voice, paragraph: await planParagraph(index, segment.text, config, voice) });
  }
  const plan = { voices, turns };
  artifactPlans.set(key, plan);
  logTiming({ artifactId, source: "planned", paragraphs: segments.length, planned: segments.length, durationMs: Math.round(performance.now() - started) });
  return plan;
}

/** An audio overview's script, or null when the content is not one. */
export function podcastSegments(content: unknown): PodcastSegment[] | null {
  const segments = (content as { segments?: unknown } | null)?.segments;
  if (!Array.isArray(segments)) return null;
  return segments.filter((segment): segment is PodcastSegment =>
    Boolean(segment) && typeof segment.text === "string" && (segment.speaker === "host" || segment.speaker === "guest"));
}
