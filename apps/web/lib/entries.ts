import { createHash, randomBytes } from "node:crypto";

import type { Prisma } from "@prisma/client";
import { FetchHttpError, type Content } from "@wallaby/extractor";

import { localizeEntryImages } from "@/lib/article-images";
import { reanchorAnnotations } from "@/lib/annotations";
import { db } from "@/lib/db";
import { parseEntryUrl } from "@wallaby/shared";
import { getExtractor } from "@/lib/extractor";
import { pageFetches } from "@/lib/metrics";
import { resolveEntryRedirect } from "@/lib/ignore-origin";
import { localSourceOf } from "@/lib/local-sources";
import { findSiteCredential } from "@/lib/site-credentials";
import { escapeHtml, parseTags, stripHtml } from "@/lib/text";
import { applyTaggingRules } from "@/lib/rules";
import { guessTextLanguage } from "@/lib/text-language";
import { log } from "@/lib/log";

export { parseTags, stripHtml } from "@/lib/text";

export type EntryInput = {
  url: string;
  title?: string | null;
  /** A caller-supplied title that yields to the extracted one, e.g. the bookmarked tab's title. */
  fallbackTitle?: string | null;
  content?: string | null;
  tags?: string[];
  archived?: boolean;
  starred?: boolean;
  createdAt?: Date;
  publishedAt?: Date;
  originUrl?: string;
  previewPicture?: string;
  publishedBy?: string[];
  /**
   * Keep the link when the site refuses or is failing for now, instead of refusing the save: the
   * reader saved it on purpose, and the worker fetches it again later. Imports retry on their own.
   */
  keepUnfetched?: boolean;
};

type EntryPublicationGuard = (transaction: Prisma.TransactionClient, entryId: string) => Promise<void>;

export function hashUrl(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

/** Labels made only of symbols slugify to nothing; hash them so they stay distinct. */
export function tagSlug(label: string): string {
  return slugify(label) || hashUrl(label).slice(0, 12);
}

export function connectTags(userId: string, labels: string[]): Prisma.TagCreateOrConnectWithoutEntriesInput[] {
  return labels.map((label) => ({
    where: { userId_slug: { userId, slug: tagSlug(label) } },
    create: { userId, label, slug: tagSlug(label) },
  }));
}

export async function createEntry(userId: string, input: EntryInput) {
  return (await createEntryWithResult(userId, input)).entry;
}

export async function createEntryWithResult(
  userId: string,
  input: EntryInput,
  beforePublish?: EntryPublicationGuard,
) {
  const normalized = parseEntryUrl(input.url);
  const givenUrl = normalized.toString();
  // The address saved before, or the one it led to: a short link and its article are one entry.
  const existing = await db.entry.findFirst({
    where: { userId, OR: [{ urlHash: hashUrl(givenUrl) }, { url: givenUrl }] },
    include: { tags: true, annotations: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) return { entry: existing, created: false as const };

  let extracted: Content | undefined;
  let extractionError: string | null = null;
  // Counted only when Wallaby fetched the page itself, not when the reader supplied its content.
  const fetched = (outcome: "ok" | "kept_unfetched" | "failed") => { if (!input.content) pageFetches.inc({ outcome }); };
  try {
    const credential = input.content ? undefined : await findSiteCredential(userId, normalized.hostname);
    extracted = await getExtractor().fetchContent(normalized, input.content ?? undefined, credential);
  } catch (error) {
    // Every identity and the archive were refused: what the site would show is an error, not the article.
    if (error instanceof FetchHttpError) {
      if (input.content) throw new PageUnavailableError(error.status);
      extracted = refused(error.status);
    } else {
      extractionError = error instanceof Error ? error.message : "Unknown extraction error";
      // The link is saved without its article.
      fetched("kept_unfetched");
    }
  }
  let httpStatus = extracted?.status;
  // An error page is not the article, even when it parses as one. Supplied content is the reader's own copy.
  if (extracted && !input.content && extracted.status >= 400) {
    const unavailable = new PageUnavailableError(extracted.status);
    if (!input.keepUnfetched || !unavailable.keepsLink) {
      fetched("failed");
      throw unavailable;
    }
    fetched("kept_unfetched");
    extractionError = unfetchedMessage(extracted.status);
    httpStatus = extracted.status;
    extracted = undefined;
  } else if (extracted) fetched("ok");

  const effectiveUrl = extracted?.url ?? givenUrl;
  const resolvedUrl = await resolveEntryRedirect(userId, givenUrl, effectiveUrl, input.originUrl ?? null);
  const domainName = new URL(resolvedUrl.url).hostname;
  const content = extracted?.html ?? (input.content ? sanitizeSuppliedContent(input.content, normalized) : "");
  const plainText = stripHtml(content);
  const title = input.title?.trim() || extracted?.title || input.fallbackTitle?.trim() || normalized.pathname.split("/").filter(Boolean).at(-1) || domainName;
  const tagConnections = connectTags(userId, parseTags(input.tags));

  const persist = (client: Prisma.TransactionClient) => client.entry.create({
    data: {
      userId,
      uid: randomBytes(12).toString("base64url").slice(0, 23),
      title: title.slice(0, 1_000),
      url: resolvedUrl.url,
      givenUrl,
      originUrl: resolvedUrl.originUrl,
      urlHash: hashUrl(givenUrl),
      content,
      summary: extracted?.summary || excerpt(plainText),
      archived: Boolean(input.archived),
      archivedAt: input.archived ? new Date() : null,
      starred: Boolean(input.starred),
      starredAt: input.starred ? new Date() : null,
      publishedAt: extracted?.date ? new Date(extracted.date) : input.publishedAt ?? null,
      publishedBy: extracted?.authors?.length ? extracted.authors : input.publishedBy ?? [],
      mimeType: extracted?.mimeType,
      language: extracted?.language || guessTextLanguage(plainText),
      readingTime: readingTime(plainText),
      domainName,
      previewPicture: extracted?.image ?? input.previewPicture,
      httpStatus,
      headers: extracted?.headers,
      isNotParsed: extracted?.isNotParsed ?? true,
      extractionError,
      ...snapshotFields(extracted),
      createdAt: input.createdAt,
      tags: { connectOrCreate: tagConnections },
    },
    include: { tags: true, annotations: true },
  });
  // An import's provenance must commit with its entry, before any post-save work.
  const created = beforePublish
    ? await db.$transaction(async (transaction) => {
        const entry = await persist(transaction);
        await beforePublish(transaction, entry.id);
        return entry;
      })
    : await persist(db);
  await finalizeEntryCreation(userId, created.id, beforePublish);
  return { entry: await db.entry.findUniqueOrThrow({ where: { id: created.id }, include: { tags: true, annotations: true } }), created: true as const };
}

export async function finalizeEntryCreation(userId: string, entryId: string, beforePublish?: EntryPublicationGuard): Promise<void> {
  try { await localizeEntryImages(entryId, { beforePublish }); }
  catch (error) {
    if (beforePublish) throw error;
    log("warn", "entry.image_capture.failed", { entryId }, error);
  }
  if (beforePublish) {
    await db.$transaction(async (transaction) => {
      await beforePublish(transaction, entryId);
      await applyTaggingRules(userId, entryId, transaction);
    });
  } else await applyTaggingRules(userId, entryId);
}

/** Labels for tag autocomplete, most used first. */
export async function tagSuggestions(userId: string): Promise<string[]> {
  const tags = await db.tag.findMany({ where: { userId }, select: { label: true }, orderBy: [{ entries: { _count: "desc" } }, { label: "asc" }], take: 1_000 });
  return tags.map(({ label }) => label);
}

export class EntryNotFoundError extends Error {
  constructor() {
    super("Entry not found");
    this.name = "EntryNotFoundError";
  }
}

/** Where the content came from when the site refused or no longer had the page; cleared once the site serves it again. */
function snapshotFields(extracted: Content | undefined) {
  return {
    snapshotUrl: extracted?.archive?.url ?? null,
    snapshotAt: extracted?.archive?.capturedAt ? new Date(extracted.archive.capturedAt) : null,
    videoId: extracted?.video?.id ?? null,
    videoSeconds: extracted?.video?.seconds ?? null,
  };
}

/** A saved video's content holds its transcript when it has timestamp links. */
const hasTranscript = (content: string) => content.includes('class="transcript-time"');

/**
 * The site answered with an HTTP error, after the other identities and the Internet Archive were
 * tried, so there is no article to save. Error pages are never stored as entries.
 */
export class PageUnavailableError extends Error {
  constructor(readonly status: number) {
    super(pageUnavailableMessage(status));
    this.name = "PageUnavailableError";
  }

  /** Whether the same address could succeed later: rate limits, timeouts, and server errors. */
  get transient(): boolean {
    return isTransientStatus(this.status);
  }

  /** Whether a save keeps the link anyway: the page exists, but the site won't serve it to Wallaby now. */
  get keepsLink(): boolean {
    return this.transient || this.status === 401 || this.status === 403 || this.status === 451;
  }
}

export const isTransientStatus = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;

/** Stands in for a fetch every identity was refused, so the save decides on its status like any other. */
const refused = (status: number) => ({ status }) as Content;

/** What a link saved without its article says, in the reader and to the apps. */
function unfetchedMessage(status: number): string {
  if (isTransientStatus(status)) return `The site could not serve the article yet (HTTP ${status}). The link is saved; Wallaby will fetch it again.`;
  return `The site refused to serve the article to Wallaby (HTTP ${status}). The link is saved; open the original, or save the page's content from your browser.`;
}

function pageUnavailableMessage(status: number): string {
  if (status === 404 || status === 410) return `The page does not exist (HTTP ${status}). Nothing was saved.`;
  if (status === 401 || status === 403 || status === 451) return `The site refused to serve this page (HTTP ${status}). Nothing was saved; save it from the browser companion with "Save content from this page" instead.`;
  if (status === 429) return "The site is limiting requests (HTTP 429). Nothing was saved; try again later.";
  if (status >= 500) return `The site is failing (HTTP ${status}). Nothing was saved; try again later.`;
  return `The site answered HTTP ${status} instead of the article. Nothing was saved.`;
}

/** A refetch that found nothing better than the saved copy, which is kept as it was. */
export class SavedCopyKeptError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SavedCopyKeptError";
  }
}

export async function reloadEntry(userId: string, entryId: string) {
  const entry = await db.entry.findFirst({ where: { id: entryId, userId } });
  if (!entry) throw new EntryNotFoundError();
  if (entry.originalPath) return reloadUploadedEntry(entry.id, entry.originalPath, entry.content);
  if (localSourceOf(entry.givenUrl) === "newsletter") throw new SavedCopyKeptError("it came from your newsletter inbox, not a web page");
  if (localSourceOf(entry.givenUrl) === "book") throw new SavedCopyKeptError("it holds passages from a book, not a web page");
  const url = new URL(entry.givenUrl);
  const credential = await findSiteCredential(userId, url.hostname);
  const extracted = await getExtractor().fetchContent(url, undefined, credential).catch((error: unknown) => {
    pageFetches.inc({ outcome: "failed" });
    throw error;
  });
  pageFetches.inc({ outcome: extracted.status >= 400 ? "failed" : "ok" });
  // A readable saved copy is replaced only by another readable one: never by an error page or a
  // placeholder, and never by an archived capture when the copy came from the site itself.
  if (extracted.status >= 400) {
    if (entry.isNotParsed) throw new PageUnavailableError(extracted.status);
    throw new SavedCopyKeptError(`the site answered HTTP ${extracted.status}`);
  }
  if (!entry.isNotParsed) {
    if (extracted.isNotParsed) throw new SavedCopyKeptError("the article could not be isolated");
    if (extracted.archive && !entry.snapshotUrl) throw new SavedCopyKeptError("the site would not serve it, and the archive's copy may be older than yours");
    if (extracted.video && !extracted.video.transcript && hasTranscript(entry.content)) throw new SavedCopyKeptError("YouTube didn't send the transcript this time");
  }
  const plainText = stripHtml(extracted.html);
  const resolvedUrl = await resolveEntryRedirect(userId, entry.url, extracted.url, entry.originUrl);
  await db.entry.update({
    where: { id: entry.id },
    data: {
      title: extracted.title || entry.title,
      url: resolvedUrl.url,
      originUrl: resolvedUrl.originUrl,
      content: extracted.html,
      summary: extracted.summary || excerpt(plainText),
      publishedAt: extracted.date ? new Date(extracted.date) : entry.publishedAt,
      publishedBy: extracted.authors,
      mimeType: extracted.mimeType,
      language: extracted.language || guessTextLanguage(plainText),
      readingTime: readingTime(plainText),
      domainName: new URL(resolvedUrl.url).hostname,
      previewPicture: extracted.image,
      httpStatus: extracted.status,
      headers: extracted.headers,
      isNotParsed: extracted.isNotParsed,
      extractionError: null,
      ...snapshotFields(extracted),
    },
  });
  const localized = await localizeEntryImages(entry.id).catch(() => null);
  const content = localized?.content ?? (await db.entry.findUniqueOrThrow({ where: { id: entry.id }, select: { content: true } })).content;
  await reanchorAnnotations(entry.id, entry.content, content);
  return db.entry.findUniqueOrThrow({ where: { id: entry.id }, include: { tags: true, annotations: true } });
}

/** An uploaded PDF is read again from its stored original, for example after the PDF reader improves. */
async function reloadUploadedEntry(entryId: string, originalPath: string, previousContent: string) {
  const { reextractOriginalPdf } = await import("@/lib/pdf-upload");
  const pdf = await reextractOriginalPdf(originalPath);
  const plainText = stripHtml(pdf.html);
  await db.entry.update({
    where: { id: entryId },
    data: { content: pdf.html, summary: pdf.summary, readingTime: readingTime(plainText), isNotParsed: false, extractionError: null },
  });
  await reanchorAnnotations(entryId, previousContent, pdf.html);
  return db.entry.findUniqueOrThrow({ where: { id: entryId }, include: { tags: true, annotations: true } });
}

/**
 * Saving a URL that is already in the library keeps that entry and folds in
 * what the new save adds: tags are merged, and status or supplied content is
 * applied only when given. Supplied content is sanitized like a first save.
 */
export async function mergeIntoExistingEntry(userId: string, entryId: string, input: { tags?: string[]; archived?: boolean; starred?: boolean; content?: string }) {
  const current = await db.entry.findFirstOrThrow({ where: { id: entryId, userId }, select: { url: true, archived: true, archivedAt: true, starred: true, starredAt: true } });
  const content = input.content ? sanitizeSuppliedContent(input.content, new URL(current.url)) : undefined;
  const text = content === undefined ? undefined : stripHtml(content);
  await db.entry.update({
    where: { id: entryId },
    data: {
      ...(input.tags?.length ? { tags: { connectOrCreate: connectTags(userId, input.tags) } } : {}),
      ...(input.archived === undefined ? {} : { archived: input.archived, archivedAt: input.archived ? current.archivedAt ?? new Date() : null }),
      ...(input.starred === undefined ? {} : { starred: input.starred, starredAt: input.starred ? current.starredAt ?? new Date() : null }),
      ...(content === undefined ? {} : { content, summary: excerpt(text!), readingTime: readingTime(text!) }),
    },
  });
}

/**
 * Saved HTML is rendered as-is in the reader and on share pages, so supplied
 * content that extraction could not process is never stored as supplied. When
 * even cleanup fails, as deeply nested markup makes it, only its text is kept.
 */
function sanitizeSuppliedContent(html: string, url: URL): string {
  try { return getExtractor().cleanupHtml(html, url); }
  catch {
    const text = stripHtml(html);
    return text ? `<p>${escapeHtml(text)}</p>` : "";
  }
}

export function readingTime(text: string, wordsPerMinute = 200): number {
  // A combining mark (a vowel sign in Hindi or Bengali, a decomposed accent) is part of its word, not a break.
  const words = text.match(/[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0;
  return words ? Math.max(1, Math.ceil(words / wordsPerMinute)) : 0;
}

function excerpt(value: string, length = 250): string {
  if (value.length <= length) return value;
  return `${value.slice(0, length).replace(/\s+\S*$/, "")} …`;
}
