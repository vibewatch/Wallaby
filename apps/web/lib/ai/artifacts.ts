import type { AiArtifact, Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

import { db } from "@/lib/db";
import { availableFeatures } from "@/lib/ai/availability";
import { AiProviderError, AiRefusalError, generateStructured, providerTimeouts, type Usage } from "@/lib/ai/llm";
import { generateImage, imageSettings, ImageError } from "@/lib/ai/images";
import { aiMediaPath, removeAiMedia, writeAiMedia } from "@/lib/ai/media";
import {
  type BriefingHighlight, IllustrationSchema, illustrationInstruction, PodcastSchema, podcastInstruction, studioDocuments, studioKinds, studioSystemPrompt,
  SummarySchema, summaryInstruction, type StudioKind,
} from "@/lib/ai/prompts";
import { articleParagraphs, formatSources, loadSources, SourceNotFoundError, SourcesTooLongError } from "@/lib/ai/sources";
import { translateParagraphs, TranslationMismatchError } from "@/lib/ai/translation";
import { AiAccessError, completeAiCall, claimAiCall } from "@/lib/billing/entitlements";
import { featureCredits, featureLabels, translationCredits, type AiFeature } from "@/lib/billing/plans";
import { languageName, normalizeLanguage, translationLanguage } from "@/lib/translation-language";
import { log } from "@/lib/log";
import { idle, markLoopAlive, runWorkerLoop, trackJob, type JobOutcome } from "@/lib/worker-jobs";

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

function sourceFingerprint(title: string, paragraphs: string[]): string {
  return createHash("sha256").update(JSON.stringify([title, paragraphs])).digest("hex");
}

function translationFingerprint(artifact: AiArtifact): string | undefined {
  return (artifact.options as { sourceFingerprint?: string } | null)?.sourceFingerprint;
}

const changedSourceMessage = "The article changed since this translation was requested. Translate it again.";

/** Old translations, including jobs still running, must not be shown for a changed article. */
export async function invalidateStaleTranslations(userId: string, entryId: string, client: Prisma.TransactionClient = db): Promise<string> {
  const entry = await client.entry.findFirst({ where: { id: entryId, userId }, select: { title: true, content: true } });
  if (!entry) throw new SourceNotFoundError("entry");
  const fingerprint = sourceFingerprint(entry.title, articleParagraphs(entry.content));
  const translations = await client.aiArtifact.findMany({ where: { userId, entryId, kind: "translation", status: { in: ["queued", "running", "ready"] } } });
  const stale = translations.filter((artifact) => translationFingerprint(artifact) !== fingerprint);
  if (stale.length) await client.aiArtifact.updateMany({
    where: { id: { in: stale.map(({ id }) => id) }, status: { in: ["queued", "running", "ready"] } },
    data: { status: "failed", error: changedSourceMessage, lockedAt: null },
  });
  return fingerprint;
}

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
 * language and readable source fingerprint, and costs by the article's length. Source changes
 * invalidate queued, running, and completed translations; a stale generation is never charged.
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
  const fingerprint = kind === "translation" ? await invalidateStaleTranslations(userId, entryId!) : undefined;
  const cached = async (client: Prisma.TransactionClient): Promise<AiArtifact | null> => {
    const pending = await client.aiArtifact.findFirst({ where: { ...where, status: { in: ["queued", "running"] } }, orderBy: { createdAt: "desc" } });
    if (pending) return pending;
    return entryOnlyKinds.has(kind) && !options.regenerate
      ? client.aiArtifact.findFirst({ where: { ...where, status: "ready" }, orderBy: { createdAt: "desc" } })
      : null;
  };
  // A claim abandoned by a stopped process must not stand in for a new request.
  await recoverStaleArtifacts(where);
  const existing = await cached(db);
  if (existing) return existing;

  const { sources } = await loadSources(userId, { entryId, notebookId });
  if (fingerprint && sourceFingerprint(sources[0].title, sources[0].paragraphs) !== fingerprint) throw new ArtifactRequestError(changedSourceMessage);
  if (!sources.some((source) => source.paragraphs.length)) throw new ArtifactRequestError("There is no readable text to work from yet");
  const credits = kind === "translation" ? translationCredits(sources[0].paragraphs.reduce((total, paragraph) => total + paragraph.length, 0)) : featureCredits[feature];
  const minutes = kind === "audio_overview" ? options.minutes : undefined;
  const highlights = kind === "audio_overview" && options.highlights?.length ? options.highlights : undefined;
  // Queued and running items hold their place among the reader's AI calls in flight, and their credits.
  return claimAiCall(userId, feature, credits, (transaction) => transaction.aiArtifact.create({
    data: { ...where, credits, ...(minutes || highlights || fingerprint ? { options: { ...(minutes ? { minutes } : {}), ...(highlights ? { highlights } : {}), ...(fingerprint ? { sourceFingerprint: fingerprint } : {}) } } : {}) },
  }), new Date(), async (transaction) => {
    if (kind === "translation" && await invalidateStaleTranslations(userId, entryId!, transaction) !== fingerprint) throw new ArtifactRequestError(changedSourceMessage);
    return cached(transaction);
  });
}

type Generated = { title?: string; content?: Prisma.InputJsonValue; media?: { data: Buffer; extension: "webp"; type: string }; usage?: Usage };

async function generate(artifact: AiArtifact, signal?: AbortSignal): Promise<Generated> {
  const kind = artifact.kind as ArtifactKind;
  const { title, sources } = await loadSources(artifact.userId, { entryId: artifact.entryId, notebookId: artifact.notebookId });
  if (kind === "translation") {
    if (translationFingerprint(artifact) !== sourceFingerprint(title, sources[0]?.paragraphs ?? [])) throw new ArtifactRequestError(changedSourceMessage);
    const language = artifact.language ?? translationLanguage(null);
    const { content, usage } = await translateParagraphs(title, sources[0]?.paragraphs ?? [], language, { signal });
    return { title: `${languageName(language)} translation of ${title}`, content, usage };
  }
  const formatted = formatSources(sources);

  if (kind === "summary") {
    const { value, usage } = await generateStructured({ feature: "summary", schema: SummarySchema, name: "summary", system: studioSystemPrompt, sources: formatted, instruction: summaryInstruction, effort: "low", signal });
    return { title: `Summary of ${title}`, content: value, usage };
  }
  if ((studioKinds as readonly string[]).includes(kind)) {
    const document = studioDocuments[kind as StudioKind];
    const { value, usage } = await generateStructured({ feature: "studio", schema: document.schema, name: kind, system: studioSystemPrompt, sources: formatted, instruction: document.instruction, effort: "medium", signal });
    const named = value as { title?: string };
    return { title: named.title || `${document.label}: ${title}`, content: { ...(value as object), sources: sources.map(({ n, entryId, title: sourceTitle }) => ({ n, entryId, title: sourceTitle })) }, usage };
  }
  if (kind === "audio_overview") {
    // The server writes the two-host script; the reader's browser performs it with the on-device voice.
    const { value, usage } = await generateStructured({ feature: "audio_overview", schema: PodcastSchema, name: "podcast", system: studioSystemPrompt, sources: formatted, instruction: podcastInstruction(sources.reduce((total, source) => total + source.paragraphs.join(" ").length, 0), requestedMinutes(artifact.options), requestedHighlights(artifact.options)), effort: "medium", signal, timeoutMs: providerTimeouts.long });
    return { title: value.title, content: { segments: value.segments }, usage };
  }
  if (kind === "illustration") {
    const settings = imageSettings();
    if (!settings) throw new ImageError("Illustrations are not set up on this instance");
    const { value, usage } = await generateStructured({ feature: "illustration", schema: IllustrationSchema, name: "illustration", system: studioSystemPrompt, sources: formatted, instruction: illustrationInstruction, effort: "low", signal });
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
 * without using up an attempt, and null is returned. With `retryProviderOutages` (the worker), an
 * artifact whose provider is down or overloaded also goes back to the queue, and the AI loop pauses
 * (see `aiProviderPauseMs`): it uses no attempt unless the call timed out, which may be the
 * request's own fault, and it fails as usual once it has waited a day.
 */
export async function processArtifact(id: string, { signal, retryProviderOutages = false }: { signal?: AbortSignal; retryProviderOutages?: boolean } = {}): Promise<AiArtifact | null> {
  if (signal?.aborted) return null;
  const claimed = await db.aiArtifact.updateMany({ where: { id, status: "queued" }, data: { status: "running", lockedAt: new Date(), attempts: { increment: 1 } } });
  if (claimed.count !== 1) return null;
  const artifact = await db.aiArtifact.findUniqueOrThrow({ where: { id } });
  const outcome = await trackJob("ai_artifact", { artifactId: artifact.id, kind: artifact.kind, attempt: artifact.attempts },
    () => runClaimedArtifact(artifact, signal, retryProviderOutages), ({ outcome }) => outcome);
  return outcome.artifact;
}

async function runClaimedArtifact(artifact: AiArtifact, signal: AbortSignal | undefined, retryProviderOutages: boolean): Promise<{ artifact: AiArtifact | null; outcome: JobOutcome }> {
  const id = artifact.id;
  // Renew the claim while it runs, so a long item (a translation in many batches) is never taken for stale.
  const renewal = setInterval(() => {
    void db.aiArtifact.updateMany({ where: { id, status: "running" }, data: { lockedAt: new Date() } }).then(() => markLoopAlive(), () => {});
  }, claimRenewalMs);
  renewal.unref();
  try {
    const generated = await generate(artifact, signal);
    let mediaPath: string | null = null;
    if (generated.media) {
      mediaPath = aiMediaPath(artifact.userId, artifact.id, generated.media.extension);
      await writeAiMedia(mediaPath, generated.media.data);
    }
    const ready = await completeAiCall(artifact.userId, featureOf(artifact.kind as ArtifactKind), artifact.credits, generated.usage, async (transaction) => {
      const current = await transaction.aiArtifact.findUniqueOrThrow({ where: { id } });
      if (current.status !== "running" || current.attempts !== artifact.attempts) throw new ArtifactRequestError("This generation is no longer running.");
      if (artifact.kind === "translation") {
        const { title, sources } = await loadSources(artifact.userId, { entryId: artifact.entryId }, transaction);
        if (translationFingerprint(artifact) !== sourceFingerprint(title, sources[0]?.paragraphs ?? [])) throw new ArtifactRequestError(changedSourceMessage);
      }
      return transaction.aiArtifact.update({
        where: { id },
        data: {
          status: "ready", title: generated.title?.slice(0, 300), content: generated.content, error: null, completedAt: new Date(), lockedAt: null,
          mediaPath, mediaType: generated.media?.type ?? null, mediaBytes: generated.media?.data.length ?? null
        },
      });
    }).catch(async (error) => {
      // The entry or notebook was deleted while this ran; its media goes with it.
      await removeAiMedia(mediaPath);
      throw error;
    });
    providerOutage.failures = 0;
    providerOutage.until = 0;
    return { artifact: ready, outcome: "succeeded" };
  } catch (error) {
    if (signal?.aborted) {
      await db.aiArtifact.updateMany({ where: { id, status: "running" }, data: { status: "queued", lockedAt: null, attempts: { decrement: 1 } } });
      log("info", "ai.artifact.requeued", { artifactId: artifact.id, kind: artifact.kind });
      return { artifact: null, outcome: "retried" };
    }
    if (retryProviderOutages && await requeueForOutage(artifact, error)) return { artifact: null, outcome: "retried" };
    log("error", "ai.artifact.failed", { artifactId: artifact.id, kind: artifact.kind, attempts: artifact.attempts }, error);
    await db.aiArtifact.updateMany({ where: { id, status: "running", attempts: artifact.attempts }, data: { status: "failed", error: failureMessage(error), lockedAt: null } });
    return { artifact: await db.aiArtifact.findUnique({ where: { id } }), outcome: "failed" };
  } finally {
    clearInterval(renewal);
  }
}

/** How long an artifact keeps waiting for its provider to come back before it fails. */
const providerOutageLimitMs = 24 * 60 * 60_000;
const providerOutage = { failures: 0, until: 0 };

/** How long the AI loop pauses after `failures` provider outages in a row: 15 seconds, doubling, at most five minutes. */
export function aiProviderPauseMs(failures: number): number {
  return failures > 0 ? Math.min(5 * 60_000, 15_000 * 2 ** (failures - 1)) : 0;
}

/** How long until the AI loop takes the next artifact, while the provider is down; 0 when it isn't. */
export function aiProviderPauseRemainingMs(now = Date.now()): number {
  return Math.max(0, providerOutage.until - now);
}

/** For tests. */
export function resetAiProviderOutage(): void {
  providerOutage.failures = 0;
  providerOutage.until = 0;
}

/** Puts an artifact whose provider is down back in the queue, and pauses the loop; false when it should fail instead. */
async function requeueForOutage(artifact: AiArtifact, error: unknown): Promise<boolean> {
  if (!(error instanceof AiProviderError && error.providerDown)) return false;
  if (Date.now() - artifact.createdAt.getTime() > providerOutageLimitMs) return false;
  const timedOut = error.reason === "timeout";
  if (timedOut && artifact.attempts >= maximumArtifactAttempts) return false;
  providerOutage.failures += 1;
  const pauseMs = aiProviderPauseMs(providerOutage.failures);
  providerOutage.until = Date.now() + pauseMs;
  await db.aiArtifact.updateMany({
    where: { id: artifact.id, status: "running" },
    data: { status: "queued", lockedAt: null, ...(timedOut ? {} : { attempts: { decrement: 1 } }) },
  });
  log("warn", "ai.provider_unavailable", { artifactId: artifact.id, kind: artifact.kind, reason: error.reason, failures: providerOutage.failures, pauseMs });
  return true;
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

/**
 * The queued artifact to run next. Oldest change first: one put back after an outage goes behind
 * the rest, so an artifact the provider keeps failing on doesn't hold up the others while it waits
 * out its day.
 */
export async function nextQueuedArtifactId(): Promise<string | null> {
  const next = await db.aiArtifact.findFirst({ where: { status: "queued" }, orderBy: [{ updatedAt: "asc" }, { createdAt: "asc" }], select: { id: true } });
  return next?.id ?? null;
}

/**
 * Processes queued artifacts until stopped; with `once`, only what is queued now. Runs inside the
 * import worker. While the provider is down it pauses between artifacts, rather than failing every
 * one in the queue.
 */
export async function runAiWorker({ once = false, signal }: { once?: boolean; signal?: AbortSignal } = {}): Promise<number> {
  let processed = 0;
  await runWorkerLoop("ai", { once, signal, idleMs: 3_000 }, async () => {
    const pause = aiProviderPauseRemainingMs();
    if (pause > 0) {
      await idle(pause, signal);
      return true;
    }
    await recoverStaleArtifacts();
    const next = await nextQueuedArtifactId();
    if (!next) return false;
    if (await processArtifact(next, { signal, retryProviderOutages: !once })) processed += 1;
    return true;
  });
  return processed;
}
