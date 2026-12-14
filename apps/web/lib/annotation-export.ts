import type { Annotation } from "@prisma/client";
import { strToU8, zipSync } from "fflate";

import { defaultAnnotationTemplate, markdownFileName, renderAnnotationMarkdown } from "@/lib/annotation-markdown";
import { db } from "@/lib/db";

/** Wallaby's public address for links back: `AUTH_URL` when set, otherwise the request's own. */
export function publicOrigin(request: Request): string {
  try {
    if (process.env.AUTH_URL) return new URL(process.env.AUTH_URL).origin;
  } catch {
    // An invalid AUTH_URL is reported by the production config check; fall back to the request.
  }
  return new URL(request.url).origin;
}

const entrySelect = {
  id: true, title: true, url: true, domainName: true, publishedBy: true, publishedAt: true, createdAt: true,
  tags: { select: { label: true }, orderBy: { label: "asc" } },
} as const;

type ExportedEntry = { id: string; title: string; url: string; domainName: string | null; publishedBy: unknown; publishedAt: Date | null; createdAt: Date; tags: { label: string }[]; annotations: Annotation[] };

async function userTemplate(userId: string): Promise<string> {
  const preference = await db.userPreference.findUnique({ where: { userId }, select: { annotationTemplate: true } });
  return preference?.annotationTemplate ?? defaultAnnotationTemplate;
}

function render(template: string, entry: ExportedEntry, origin: string): string {
  return renderAnnotationMarkdown(template, {
    entry: {
      id: entry.id,
      title: entry.title,
      url: entry.url,
      domain: entry.domainName,
      authors: Array.isArray(entry.publishedBy) ? entry.publishedBy.filter((author): author is string => typeof author === "string") : [],
      tags: entry.tags.map(({ label }) => label),
      savedAt: entry.createdAt,
      publishedAt: entry.publishedAt,
    },
    highlights: entry.annotations.map((annotation) => ({ id: annotation.id, quote: annotation.quote, note: annotation.text, color: annotation.color, createdAt: annotation.createdAt })),
    origin,
  });
}

/** One article's highlights as a Markdown file, or null when the entry is not the user's. */
export async function entryAnnotationMarkdown(userId: string, entryId: string, origin: string): Promise<{ fileName: string; markdown: string } | null> {
  const [entry, template] = await Promise.all([
    db.entry.findFirst({ where: { id: entryId, userId }, select: { ...entrySelect, annotations: { orderBy: { createdAt: "asc" } } } }),
    userTemplate(userId),
  ]);
  return entry ? { fileName: markdownFileName(entry.title, new Set()), markdown: render(template, entry, origin) } : null;
}

/** Every article with highlights, one Markdown file each, in a ZIP archive. */
export async function allAnnotationsZip(userId: string, origin: string): Promise<Uint8Array> {
  const [entries, template] = await Promise.all([
    db.entry.findMany({
      where: { userId, annotations: { some: {} } },
      orderBy: { createdAt: "asc" },
      select: { ...entrySelect, annotations: { orderBy: { createdAt: "asc" } } },
    }),
    userTemplate(userId),
  ]);
  const used = new Set<string>();
  const files = Object.fromEntries(entries.map((entry) => [markdownFileName(entry.title, used), strToU8(render(template, entry, origin))]));
  return zipSync(files);
}

/** `Content-Disposition` for a download, with an ASCII fallback and the UTF-8 name. */
export function attachment(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
