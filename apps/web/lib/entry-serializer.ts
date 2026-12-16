import { createHash } from "node:crypto";

import type { Annotation, Entry, Tag } from "@prisma/client";

import { parseAnchors } from "@/lib/annotation-anchors";
import { type MediaOwner, withMediaAccess } from "@/lib/media-access";
import { sharePath } from "@/lib/share-links";

type EntryFields = Pick<Entry,
  | "id" | "userId" | "url" | "originUrl" | "title" | "summary" | "domainName" | "language" | "readingTime"
  | "previewPicture" | "publishedAt" | "publishedBy" | "archived" | "archivedAt" | "starred" | "starredAt"
  | "readingProgress" | "listenParagraph" | "listenedAt" | "isNotParsed" | "snapshotUrl" | "snapshotAt" | "shareNonce" | "createdAt" | "updatedAt"> & Partial<Pick<Entry, "originalPath" | "originalName" | "videoId" | "videoSeconds">> & { content?: string; tags: Pick<Tag, "label">[] };
/** API responses sign image links for the owner, so they need the owner's link version too. */
type SerializableEntry = EntryFields & { user: { mediaLinkVersion: number } };

/**
 * The public JSON shape of an entry, shared by the API and library exports. For the API, stored
 * images (`/media/<id>`) in the content and preview carry signed links, which apps' web views
 * can load without the token (lib/media-access.ts); exports keep the plain paths.
 */
export function serializeEntry(entry: SerializableEntry, { content = false }: { content?: boolean } = {}) {
  return serialize(entry, content, { id: entry.userId, mediaLinkVersion: entry.user.mediaLinkVersion });
}

function serialize(entry: EntryFields, content: boolean, owner: MediaOwner | null) {
  const signMedia = owner !== null;
  const media = (value: string) => owner ? withMediaAccess(value, owner) : value;
  const html = content ? media(entry.content ?? "") : undefined;
  return {
    id: entry.id,
    url: entry.url,
    originUrl: entry.originUrl,
    title: entry.title,
    summary: entry.summary,
    // The version lets an app that keeps the article ask again without downloading the same text (`known`).
    ...(html !== undefined ? { content: html, ...(signMedia ? { contentVersion: contentVersion(html) } : {}) } : {}),
    domain: entry.domainName,
    language: entry.language,
    readingTime: entry.readingTime,
    previewImage: entry.previewPicture ? media(entry.previewPicture) : entry.previewPicture,
    authors: Array.isArray(entry.publishedBy) ? entry.publishedBy.filter((author): author is string => typeof author === "string") : [],
    publishedAt: entry.publishedAt?.toISOString() ?? null,
    archived: entry.archived,
    archivedAt: entry.archivedAt?.toISOString() ?? null,
    starred: entry.starred,
    starredAt: entry.starredAt?.toISOString() ?? null,
    tags: entry.tags.map(({ label }) => label),
    readingProgress: entry.readingProgress,
    listenParagraph: entry.listenParagraph,
    listenedAt: entry.listenedAt?.toISOString() ?? null,
    extractionFailed: entry.isNotParsed,
    snapshot: entry.snapshotUrl ? { url: entry.snapshotUrl, capturedAt: entry.snapshotAt?.toISOString() ?? null } : null,
    shareUrl: sharePath(entry),
    video: entry.videoId ? { id: entry.videoId, seconds: entry.videoSeconds ?? null } : null,
    originalFile: entry.originalPath ? { url: `/api/entries/${entry.id}/original`, name: entry.originalName ?? "document.pdf" } : null,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

/**
 * A short fingerprint of an entry's content as served (highlights marked, image links signed): it
 * changes when the text, a highlight, or the weekly image links change.
 */
export function contentVersion(html: string): string {
  return createHash("sha256").update(html).digest("base64url").slice(0, 16);
}

export function serializeAnnotation(annotation: Annotation) {
  return {
    id: annotation.id,
    entryId: annotation.entryId,
    text: annotation.text,
    quote: annotation.quote,
    color: annotation.color,
    ranges: annotation.ranges,
    anchors: parseAnchors(annotation.anchors),
    detached: annotation.detached,
    createdAt: annotation.createdAt.toISOString(),
    updatedAt: annotation.updatedAt.toISOString(),
  };
}

/** An exported entry carries its content and notes so an import restores it whole. */
export function serializeExportEntry(entry: EntryFields & { content: string; annotations: Annotation[] }) {
  return {
    ...serialize(entry, true, null),
    annotations: entry.annotations.map(({ text, quote, color, ranges, anchors, createdAt }) => ({ text, quote, color, ranges, anchors: parseAnchors(anchors), createdAt: createdAt.toISOString() })),
  };
}

/** Columns the serializer reads, for queries that select rather than include. */
export const entryApiSelect = {
  id: true, userId: true, url: true, originUrl: true, title: true, summary: true, domainName: true, language: true, readingTime: true,
  previewPicture: true, publishedAt: true, publishedBy: true, archived: true, archivedAt: true, starred: true, starredAt: true,
  readingProgress: true, listenParagraph: true, listenedAt: true, isNotParsed: true, snapshotUrl: true, snapshotAt: true, shareNonce: true, originalPath: true, originalName: true, videoId: true, videoSeconds: true,
  createdAt: true, updatedAt: true,
  tags: { select: { label: true }, orderBy: { label: "asc" } },
  user: { select: { mediaLinkVersion: true } },
} as const;
