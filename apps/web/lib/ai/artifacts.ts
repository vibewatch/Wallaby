import type { AiArtifact, Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { availableFeatures } from "@/lib/ai/availability";
import { AiProviderError, AiRefusalError, generateStructured, providerTimeouts, type Usage } from "@/lib/ai/llm";
import { generateImage, imageSettings, ImageError } from "@/lib/ai/images";
import { aiMediaPath, removeAiMedia, writeAiMedia } from "@/lib/ai/media";
import {
  type BriefingHighlight, IllustrationSchema, illustrationInstruction, PodcastSchema, podcastInstruction, studioDocuments, studioKinds, studioSystemPrompt,
  SummarySchema, summaryInstruction, type StudioKind,
} from "@/lib/ai/prompts";
import { formatSources, loadSources, SourceNotFoundError, SourcesTooLongError } from "@/lib/ai/sources";
import { translateParagraphs, TranslationMismatchError } from "@/lib/ai/translation";
import { AiAccessError, chargeCredits, claimAiCall } from "@/lib/billing/entitlements";
import { featureCredits, featureLabels, translationCredits, type AiFeature } from "@/lib/billing/plans";
import { languageName, normalizeLanguage, translationLanguage } from "@/lib/translation-language";
import { log } from "@/lib/log";

/** Narration is not here: the reader's browser speaks the article with the on-device voice. */
export const artifactKinds = ["summary", ...studioKinds, "audio_overview", "illustration", "translation"] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (artifactKinds as readonly string[]).includes(value);
}

function featureOf(kind: ArtifactKind): AiFeature {
  if (kind === "summary" || kind === "audio_overview" || kind === "illustration" || kind === "translation") return kind;
  return "studio";
}

export const artifactLabels: Record<ArtifactKind, string> = {
  summary: "Summary",
  briefing: studioDocuments.briefing.label,
  study_guide: studioDocuments.study_guide.label,
  faq: studioDocuments.faq.label,
  timeline: studioDocuments.timeline.label,
  mind_map: studioDocuments.mind_map.label,
  audio_overview: "Audio overview",
  illustration: "Illustration",
  translation: "Translation",
};

/** Kinds that describe one article only, and are kept once made rather than made again. */
const entryOnlyKinds = new Set<ArtifactKind>(["summary", "translation"]);

export class ArtifactRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactRequestError";
  }
}

type Target = { entryId?: string | null; notebookId?: string | null };

/** The target language of a translation request: the one asked for, else the reader's preference. */
async function requestedLanguage(userId: string, language: string | undefined): Promise<string> {
  if (language !== undefined) {
    const normalized = normalizeLanguage(language);
    if (!normalized) throw new ArtifactRequestError("Choose a language such as zh-CN, es, or ja");
    return normalized;
  }
  return translationLanguage(await db.userPreference.findUnique({ where: { userId }, select: { language: true, translationLanguage: true } }));
}

/**
 * Queues something to generate, after checking the reader's plan and credits. A request that is
 * already queued or running is returned instead of repeated, and a summary or translation that
 * exists is reused unless the reader asks for a new one. A translation is one per article and
 * language, and costs by the article's length.
 */
export async function requestArtifact(userId: string, kind: ArtifactKind, target: Target, options: { regenerate?: boolean; language?: string; minutes?: number; highlights?: BriefingHighlight[] } = {}): Promise<AiArtifact> {
  const entryId = target.entryId || null;
  const notebookId = target.notebookId || null;
  if (Boolean(entryId) === Boolean(notebookId)) throw new ArtifactRequestError("Choose an article or a notebook");
  if (entryOnlyKinds.has(kind) && !entryId) throw new ArtifactRequestError(`${artifactLabels[kind]} is made for one article at a time`);
  const feature = featureOf(kind);
  if (!availableFeatures()[feature]) throw new AiAccessError("unavailable", `${featureLabels[feature]} are not set up on this instance.`, feature);

  const language = kind === "translation" ? await requestedLanguage(userId, options.language) : null;
  const where = { userId, entryId, notebookId, kind, language };
  // A claim abandoned by a stopped process must not stand in for a new request.
  await recoverStaleArtifacts(where);
  const pending = await db.aiArtifact.findFirst({ where: { ...where, status: { in: ["queued", "running"] } }, orderBy: { createdAt: "desc" } });
  if (pending) return pending;
  if (entryOnlyKinds.has(kind) && !options.regenerate) {
    const ready = await db.aiArtifact.findFirst({ where: { ...where, status: "ready" }, orderBy: { createdAt: "desc" } });
    if (ready) return ready;
  }

  const { sources } = await loadSources(userId, { entryId, notebookId });
  if (!sources.some((source) => source.paragraphs.length)) throw new ArtifactRequestError("There is no readable text to work from yet");
  const credits = kind === "translation" ? translationCredits(sources[0].paragraphs.reduce((total, paragraph) => total + paragraph.length, 0)) : featureCredits[feature];
  const minutes = kind === "audio_overview" ? options.minutes : undefined;
  const highlights = kind === "audio_overview" && options.highlights?.length ? options.highlights : undefined;
  // Queued and running items hold their place among the reader's AI calls in flight, and their credits.
  return claimAiCall(userId, feature, credits, (transaction) => transaction.aiArtifact.create({
    data: { ...where, credits, ...(minutes || highlights ? { options: { ...(minutes ? { minutes } : {}), ...(highlights ? { highlights } : {}) } } : {}) },
  }));
}

type Generated = { title?: string; content?: Prisma.InputJsonValue; media?: { data: Buffer; extension: "webp"; type: string }; usage?: Usage };

async function generate(artifact: AiArtifact, signal?: AbortSignal): Promise<Generated> {
  const kind = artifact.kind as ArtifactKind;
  const { title, sources } = await loadSources(artifact.userId, { entryId: artifact.entryId, notebookId: artifact.notebookId });
  if (kind === "translation") {
    const language = artifact.language ?? translationLanguage(null);
    const { content, usage } = await translateParagraphs(title, sources[0]?.paragraphs ?? [], language, { signal });
    return { title: `${languageName(language)} translation of ${title}`, content, usage };
  }
  const formatted = formatSources(sources);

  if (kind === "summary") {
    const { value, usage } = await generateStructured({ schema: SummarySchema, name: "summary", system: studioSystemPrompt, sources: formatted, instruction: summaryInstruction, effort: "low", signal });
    return { title: `Summary of ${title}`, content: value, usage };
  }
  if ((studioKinds as readonly string[]).includes(kind)) {
    const document = studioDocuments[kind as StudioKind];
    const { value, usage } = await generateStructured({ schema: document.schema, name: kind, system: studioSystemPrompt, sources: formatted, instruction: document.instruction, effort: "medium", signal });
    const named = value as { title?: string };
    return { title: named.title || `${document.label}: ${title}`, content: { ...(value as object), sources: sources.map(({ n, entryId, title: sourceTitle }) => ({ n, entryId, title: sourceTitle })) }, usage };
  }
  if (kind === "audio_overview") {
    // The server writes the two-host script; the reader's browser performs it with the on-device voice.
    const { value, usage } = await generateStructured({ schema: PodcastSchema, name: "podcast", system: studioSystemPrompt, sources: formatted, instruction: podcastInstruction(sources.reduce((total, source) => total + source.paragraphs.join(" ").length, 0), requestedMinutes(artifact.options), requestedHighlights(artifact.options)), effort: "medium", signal, timeoutMs: providerTimeouts.long });
    return { title: value.title, content: { segments: value.segments }, usage };
  }
  if (kind === "illustration") {
    const settings = imageSettings();
    if (!settings) throw new ImageError("Illustrations are not set up on this instance");
    const { value, usage } = await generateStructured({ schema: IllustrationSchema, name: "illustration", system: studioSystemPrompt, sources: formatted, instruction: illustrationInstruction, effort: "low", signal });
    const picture = await generateImage(settings, value.prompt, fetch, { signal });
    return { title: `Illustration for ${title}`, content: { alt: value.alt, prompt: value.prompt, width: picture.width, height: picture.height }, media: { data: picture.image, extension: "webp", type: "image/webp" }, usage };
  }
  throw new ArtifactRequestError("Unknown kind");
}

/** Old highlights a daily briefing closes with, when the reader asked for them. */
function requestedHighlights(options: Prisma.JsonValue): BriefingHighlight[] {
  const highlights = (options as { highlights?: unknown } | null)?.highlights;
  return Array.isArray(highlights)
    ? highlights.filter((item): item is BriefingHighlight => typeof item?.quote === "string" && typeof item?.title === "string").slice(0, 2)
    : [];
}

/** The length an audio overview was asked to have, when it was (a daily briefing's, say). */
function requestedMinutes(options: Prisma.JsonValue): number | undefined {
  const minutes = (options as { minutes?: unknown } | null)?.minutes;
  return typeof minutes === "number" && minutes > 0 ? minutes : undefined;
}

/** Errors the reader can act on keep their message; anything else is reported generically. */
function failureMessage(error: unknown): string {
  if (error instanceof AiRefusalError || error instanceof AiProviderError || error instanceof ImageError
    || error instanceof SourcesTooLongError || error instanceof SourceNotFoundError || error instanceof ArtifactRequestError
    || error instanceof TranslationMismatchError) return error.message;
  return "Something went wrong while generating this. Nothing was charged; try again.";
}

/**
 * Runs one queued artifact. The claim is atomic, so a worker and the web process never both run
 * it. When `signal` aborts (the worker is shutting down) the artifact goes back to the queue
 * without using up an attempt, and null is returned.
 */
export async function processArtifact(id: string, { signal }: { signal?: AbortSignal } = {}): Promise<AiArtifact | null> {
  if (signal?.aborted) return null;
  const claimed = await db.aiArtifact.updateMany({ where: { id, status: "queued" }, data: { status: "running", lockedAt: new Date(), attempts: { increment: 1 } } });
  if (claimed.count !== 1) return null;
  const artifact = await db.aiArtifact.findUniqueOrThrow({ where: { id } });
  // Renew the claim while it runs, so a long item (a translation in many batches) is never taken for stale.
  const renewal = setInterval(() => {
    void db.aiArtifact.updateMany({ where: { id, status: "running" }, data: { lockedAt: new Date() } }).catch(() => {});
  }, claimRenewalMs);
  renewal.unref();
  try {
    const generated = await generate(artifact, signal);
    let mediaPath: string | null = null;
    if (generated.media) {
      mediaPath = aiMediaPath(artifact.userId, artifact.id, generated.media.extension);
      await writeAiMedia(mediaPath, generated.media.data);
    }
    const ready = await db.aiArtifact.update({
      where: { id },
      data: {
        status: "ready", title: generated.title?.slice(0, 300), content: generated.content, error: null, completedAt: new Date(), lockedAt: null,
        mediaPath, mediaType: generated.media?.type ?? null, mediaBytes: generated.media?.data.length ?? null
      },
    }).catch(async (error) => {
      // The entry or notebook was deleted while this ran; its media goes with it.
      await removeAiMedia(mediaPath);
      throw error;
    });
    await chargeCredits(artifact.userId, featureOf(artifact.kind as ArtifactKind), artifact.credits, generated.usage);
    return ready;
  } catch (error) {
    if (signal?.aborted) {
      await db.aiArtifact.updateMany({ where: { id, status: "running" }, data: { status: "queued", lockedAt: null, attempts: { decrement: 1 } } });
      log("info", "ai.artifact.requeued", { artifactId: artifact.id, kind: artifact.kind });
      return null;
    }
    log("error", "ai.artifact.failed", { artifactId: artifact.id, kind: artifact.kind, attempts: artifact.attempts }, error);
    await db.aiArtifact.updateMany({ where: { id }, data: { status: "failed", error: failureMessage(error), lockedAt: null } });
    return db.aiArtifact.findUnique({ where: { id } });
  } finally {
    clearInterval(renewal);
  }
}

/** How often a running artifact's claim is renewed. */
const claimRenewalMs = 60_000;
/** An artifact still "running" this long after its claim (or its last renewal) belonged to a process that stopped. */
export const staleArtifactAfterMs = 20 * 60_000;
/** Claims a stale artifact gets before it is failed rather than queued again. */
export const maximumArtifactAttempts = 3;
export const interruptedArtifactMessage = "This was interrupted before it finished. Nothing was charged; try again.";

/**
 * Recovers artifacts whose claim went stale (the process running them stopped): queued again
 * while they have attempts left, failed as interrupted once they have none. Returns how many of
 * each. `where` narrows it to one request's artifacts.
 */
export async function recoverStaleArtifacts(where: Prisma.AiArtifactWhereInput = {}, now = new Date()): Promise<{ requeued: number; failed: number }> {
  const stale = { ...where, status: "running", lockedAt: { lt: new Date(now.getTime() - staleArtifactAfterMs) } };
  const requeued = await db.aiArtifact.updateMany({ where: { ...stale, attempts: { lt: maximumArtifactAttempts } }, data: { status: "queued", lockedAt: null } });
  const failed = await db.aiArtifact.updateMany({ where: { ...stale, attempts: { gte: maximumArtifactAttempts } }, data: { status: "failed", error: interruptedArtifactMessage, lockedAt: null } });
  if (requeued.count || failed.count) log("warn", "ai.artifact.stale_recovered", { requeued: requeued.count, failed: failed.count });
  return { requeued: requeued.count, failed: failed.count };
}

/** Processes queued artifacts until stopped; with `once`, only what is queued now. Runs inside the import worker. */
export async function runAiWorker({ once = false, signal }: { once?: boolean; signal?: AbortSignal } = {}): Promise<number> {
  let processed = 0;
  while (!signal?.aborted) {
    await recoverStaleArtifacts();
    const next = await db.aiArtifact.findFirst({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (next) {
      if (await processArtifact(next.id, { signal })) processed += 1;
      continue;
    }
    if (once) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3_000);
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return processed;
}
