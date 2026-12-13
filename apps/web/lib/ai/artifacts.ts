import type { AiArtifact, Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { availableFeatures } from "@/lib/ai/availability";
import { AiProviderError, AiRefusalError, generateStructured, type Usage } from "@/lib/ai/claude";
import { generateImage, imageSettings, ImageError } from "@/lib/ai/images";
import { aiMediaPath, removeAiMedia, writeAiMedia } from "@/lib/ai/media";
import {
  IllustrationSchema, illustrationInstruction, PodcastSchema, podcastInstruction, studioDocuments, studioKinds, studioSystemPrompt,
  SummarySchema, summaryInstruction, type StudioKind,
} from "@/lib/ai/prompts";
import { formatSources, loadSources, SourceNotFoundError, SourcesTooLongError } from "@/lib/ai/sources";
import { maximumNarrationCharacters, narrate, performConversation, SpeechError, speechSettings } from "@/lib/ai/speech";
import { AiAccessError, assertEntitled, chargeCredits } from "@/lib/billing/entitlements";
import { featureCredits, featureLabels, narrationCredits, type AiFeature } from "@/lib/billing/plans";

export const artifactKinds = ["summary", ...studioKinds, "narration", "audio_overview", "illustration"] as const;
export type ArtifactKind = (typeof artifactKinds)[number];

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (artifactKinds as readonly string[]).includes(value);
}

export function featureOf(kind: ArtifactKind): AiFeature {
  if (kind === "summary" || kind === "narration" || kind === "audio_overview" || kind === "illustration") return kind;
  return "studio";
}

export const artifactLabels: Record<ArtifactKind, string> = {
  summary: "Summary",
  briefing: studioDocuments.briefing.label,
  study_guide: studioDocuments.study_guide.label,
  faq: studioDocuments.faq.label,
  timeline: studioDocuments.timeline.label,
  mind_map: studioDocuments.mind_map.label,
  narration: "Narration",
  audio_overview: "Audio overview",
  illustration: "Illustration",
};

/** Kinds that describe one article only, and are kept once made rather than made again. */
const entryOnlyKinds = new Set<ArtifactKind>(["summary", "narration"]);

export class ArtifactRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactRequestError";
  }
}

type Target = { entryId?: string | null; notebookId?: string | null };

/**
 * Queues something to generate, after checking the reader's plan and credits. A request that is
 * already queued or running is returned instead of repeated, and a summary or narration that
 * exists is reused unless the reader asks for a new one.
 */
export async function requestArtifact(userId: string, kind: ArtifactKind, target: Target, options: { regenerate?: boolean } = {}): Promise<AiArtifact> {
  const entryId = target.entryId || null;
  const notebookId = target.notebookId || null;
  if (Boolean(entryId) === Boolean(notebookId)) throw new ArtifactRequestError("Choose an article or a notebook");
  if (entryOnlyKinds.has(kind) && !entryId) throw new ArtifactRequestError(`${artifactLabels[kind]} is made for one article at a time`);
  const feature = featureOf(kind);
  if (!availableFeatures()[feature]) throw new AiAccessError("unavailable", `${featureLabels[feature]} are not set up on this instance.`, feature);

  const where = { userId, entryId, notebookId, kind };
  const pending = await db.aiArtifact.findFirst({ where: { ...where, status: { in: ["queued", "running"] } }, orderBy: { createdAt: "desc" } });
  if (pending) return pending;
  if (entryOnlyKinds.has(kind) && !options.regenerate) {
    const ready = await db.aiArtifact.findFirst({ where: { ...where, status: "ready" }, orderBy: { createdAt: "desc" } });
    if (ready) return ready;
  }

  const { sources } = await loadSources(userId, { entryId, notebookId });
  if (!sources.some((source) => source.paragraphs.length)) throw new ArtifactRequestError("There is no readable text to work from yet");
  const characters = sources.reduce((total, source) => total + source.paragraphs.join(" ").length, 0);
  if (kind === "narration" && characters > maximumNarrationCharacters) throw new ArtifactRequestError("This article is too long to narrate in one piece");
  const credits = kind === "narration" ? narrationCredits(characters) : featureCredits[feature as Exclude<AiFeature, "narration">];
  await assertEntitled(userId, feature, credits);
  return db.aiArtifact.create({ data: { ...where, credits } });
}

type Generated = { title?: string; content?: Prisma.InputJsonValue; media?: { data: Buffer; extension: "mp3" | "webp"; type: string }; durationMs?: number; usage?: Usage };

async function generate(artifact: AiArtifact): Promise<Generated> {
  const kind = artifact.kind as ArtifactKind;
  const { title, sources } = await loadSources(artifact.userId, { entryId: artifact.entryId, notebookId: artifact.notebookId });
  const formatted = formatSources(sources);

  if (kind === "summary") {
    const { value, usage } = await generateStructured({ schema: SummarySchema, system: studioSystemPrompt, sources: formatted, instruction: summaryInstruction, effort: "low" });
    return { title: `Summary of ${title}`, content: value, usage };
  }
  if ((studioKinds as readonly string[]).includes(kind)) {
    const document = studioDocuments[kind as StudioKind];
    const { value, usage } = await generateStructured({ schema: document.schema, system: studioSystemPrompt, sources: formatted, instruction: document.instruction, effort: "medium" });
    const named = value as { title?: string };
    return { title: named.title || `${document.label}: ${title}`, content: { ...(value as object), sources: sources.map(({ n, entryId, title: sourceTitle }) => ({ n, entryId, title: sourceTitle })) }, usage };
  }
  if (kind === "narration") {
    const settings = speechSettings();
    if (!settings) throw new SpeechError("Narration is not set up on this instance");
    const narration = await narrate(settings, sources[0].paragraphs);
    return { title: `Narration of ${title}`, content: { timeline: narration.timeline, voice: settings.narrator }, media: { data: narration.audio, extension: "mp3", type: "audio/mpeg" }, durationMs: narration.durationMs };
  }
  if (kind === "audio_overview") {
    const settings = speechSettings();
    if (!settings) throw new SpeechError("Audio overviews are not set up on this instance");
    const { value, usage } = await generateStructured({ schema: PodcastSchema, system: studioSystemPrompt, sources: formatted, instruction: podcastInstruction(sources.reduce((total, source) => total + source.paragraphs.join(" ").length, 0)), effort: "medium" });
    const performance = await performConversation(settings, value.segments);
    return { title: value.title, content: { segments: value.segments }, media: { data: performance.audio, extension: "mp3", type: "audio/mpeg" }, durationMs: performance.durationMs, usage };
  }
  if (kind === "illustration") {
    const settings = imageSettings();
    if (!settings) throw new ImageError("Illustrations are not set up on this instance");
    const { value, usage } = await generateStructured({ schema: IllustrationSchema, system: studioSystemPrompt, sources: formatted, instruction: illustrationInstruction, effort: "low" });
    const picture = await generateImage(settings, value.prompt);
    return { title: `Illustration for ${title}`, content: { alt: value.alt, prompt: value.prompt, width: picture.width, height: picture.height }, media: { data: picture.image, extension: "webp", type: "image/webp" }, usage };
  }
  throw new ArtifactRequestError("Unknown kind");
}

/** Errors the reader can act on keep their message; anything else is reported generically. */
function failureMessage(error: unknown): string {
  if (error instanceof AiRefusalError || error instanceof AiProviderError || error instanceof SpeechError || error instanceof ImageError
    || error instanceof SourcesTooLongError || error instanceof SourceNotFoundError || error instanceof ArtifactRequestError) return error.message;
  return "Something went wrong while generating this. Nothing was charged; try again.";
}

/** Runs one queued artifact. The claim is atomic, so a worker and the web process never both run it. */
export async function processArtifact(id: string): Promise<AiArtifact | null> {
  const claimed = await db.aiArtifact.updateMany({ where: { id, status: "queued" }, data: { status: "running", lockedAt: new Date(), attempts: { increment: 1 } } });
  if (claimed.count !== 1) return null;
  const artifact = await db.aiArtifact.findUniqueOrThrow({ where: { id } });
  try {
    const generated = await generate(artifact);
    let mediaPath: string | null = null;
    if (generated.media) {
      mediaPath = aiMediaPath(artifact.userId, artifact.id, generated.media.extension);
      await writeAiMedia(mediaPath, generated.media.data);
    }
    const ready = await db.aiArtifact.update({
      where: { id },
      data: {
        status: "ready", title: generated.title?.slice(0, 300), content: generated.content, error: null, completedAt: new Date(), lockedAt: null,
        mediaPath, mediaType: generated.media?.type ?? null, mediaBytes: generated.media?.data.length ?? null, durationMs: generated.durationMs ?? null,
      },
    }).catch(async (error) => {
      // The entry or notebook was deleted while this ran; its media goes with it.
      await removeAiMedia(mediaPath);
      throw error;
    });
    await chargeCredits(artifact.userId, featureOf(artifact.kind as ArtifactKind), artifact.credits, generated.usage);
    return ready;
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "ai.artifact.failed", service: "wallaby", kind: artifact.kind, errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
    await db.aiArtifact.updateMany({ where: { id }, data: { status: "failed", error: failureMessage(error), lockedAt: null } });
    return db.aiArtifact.findUnique({ where: { id } });
  }
}

/** An artifact still "running" this long after its claim belonged to a process that stopped. */
const staleAfterMs = 20 * 60_000;

/** Processes queued artifacts until stopped; with `once`, only what is queued now. Runs inside the import worker. */
export async function runAiWorker({ once = false, signal }: { once?: boolean; signal?: AbortSignal } = {}): Promise<number> {
  let processed = 0;
  while (!signal?.aborted) {
    await db.aiArtifact.updateMany({ where: { status: "running", lockedAt: { lt: new Date(Date.now() - staleAfterMs) }, attempts: { lt: 3 } }, data: { status: "queued", lockedAt: null } });
    const next = await db.aiArtifact.findFirst({ where: { status: "queued" }, orderBy: { createdAt: "asc" }, select: { id: true } });
    if (next) {
      if (await processArtifact(next.id)) processed += 1;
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
