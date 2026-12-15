import type { Prisma, User } from "@prisma/client";

import { deleteEntriesWithMedia } from "@/lib/article-images";
import { db } from "@/lib/db";
import { createEntryWithResult, parseTags, reloadEntry } from "@/lib/entries";
import { renderExport, type TextExportFormat } from "@/lib/exports";
import { enqueueNormalizedImport, processImportJob, type ImportWorkerResult } from "@/lib/import-queue";
import { importSources, parseImport, resolveImportSource, type ImportSource } from "@/lib/importers";

type UserIdentity = Pick<User, "id" | "username" | "email">;

/** Operators may name an account by username, email address, or ID. */
export async function findCliUser(identifier: string): Promise<UserIdentity> {
  const value = identifier.trim();
  if (!value) throw new Error("A username, email address, or user ID is required");
  const user = await db.user.findFirst({ where: { OR: [{ username: value }, { email: value.toLowerCase() }, { id: value }] }, select: { id: true, username: true, email: true } });
  if (!user) throw new Error(`No Wallaby user matches “${value}”`);
  return user;
}

export function cliImporterSource(value: string): ImportSource {
  const normalized = value.trim().toLowerCase();
  if ((importSources as readonly string[]).includes(normalized)) return normalized as ImportSource;
  throw new Error(`Unsupported importer “${value}”. Choose one of: ${importSources.join(", ")}`);
}

export async function importLibrary(input: {
  userId: string;
  source: ImportSource;
  filename: string;
  contents: string;
  markAsRead?: boolean;
  /** Keep only the content in the file, without fetching any article. */
  noFetch?: boolean;
  queueOnly?: boolean;
}): Promise<ImportWorkerResult> {
  const format = resolveImportSource(input.source, input.filename, input.contents);
  const entries = parseImport(format, input.filename, input.contents).map((entry) => ({
    ...entry,
    archived: input.markAsRead || entry.archived,
    content: input.noFetch ? entry.content ?? "<p></p>" : entry.content,
  }));
  const job = await enqueueNormalizedImport(input.userId, format, entries);
  if (input.queueOnly) return { id: job.id, status: job.status, total: job.total, imported: 0, skipped: 0, failed: 0 };
  const processed = await processImportJob(job.id) ?? await db.importJob.findUniqueOrThrow({ where: { id: job.id } });
  return { id: processed.id, status: processed.status, total: processed.total, imported: processed.imported, skipped: processed.skipped, failed: processed.failed };
}

export async function importSingleUrl(input: { userId: string; url: string; tags?: string; markAsRead?: boolean }) {
  return createEntryWithResult(input.userId, { url: input.url, tags: parseTags(input.tags), archived: input.markAsRead });
}

export async function exportLibrary(userId: string, format: TextExportFormat = "json"): Promise<string> {
  const entries = await db.entry.findMany({ where: { userId }, include: { tags: true, annotations: true }, orderBy: { createdAt: "desc" } });
  return renderExport(entries, format).body;
}

export async function reloadLibraries(input: {
  userId?: string;
  onlyNotParsed?: boolean;
  reloader?: (userId: string, entryId: string) => Promise<unknown>;
} = {}): Promise<{ total: number; reloaded: number; failed: number }> {
  const entries = await db.entry.findMany({
    where: { userId: input.userId, ...(input.onlyNotParsed ? { isNotParsed: true } : {}) },
    select: { id: true, userId: true },
    orderBy: { createdAt: "asc" },
  });
  const reloader = input.reloader ?? reloadEntry;
  let reloaded = 0;
  let failed = 0;
  for (const entry of entries) {
    try { await reloader(entry.userId, entry.id); reloaded += 1; }
    catch { failed += 1; }
  }
  return { total: entries.length, reloaded, failed };
}

/**
 * Entries saved from an HTTP error page (status 400 or above) before such pages were refused. They
 * are listed by default; `write` deletes them with their stored media.
 */
export async function removeErrorPageEntries(input: { userId?: string; write?: boolean } = {}): Promise<{ found: number; deleted: number; entries: { id: string; user: string; status: number | null; title: string; url: string; annotations: number }[] }> {
  // Links kept without their article (the site refused or failed when they were saved) are not error pages.
  const where = { httpStatus: { gte: 400 }, NOT: { content: "" } } satisfies Prisma.EntryWhereInput;
  const found = await db.entry.findMany({
    where: { ...where, userId: input.userId },
    select: { id: true, userId: true, httpStatus: true, title: true, url: true, user: { select: { username: true } }, _count: { select: { annotations: true } } },
    orderBy: { createdAt: "asc" },
  });
  let deleted = 0;
  if (input.write) {
    for (const userId of new Set(found.map((entry) => entry.userId))) {
      deleted += await deleteEntriesWithMedia(userId, { ...where, id: { in: found.filter((entry) => entry.userId === userId).map((entry) => entry.id) } });
    }
  }
  return {
    found: found.length,
    deleted,
    entries: found.map((entry) => ({ id: entry.id, user: entry.user.username, status: entry.httpStatus, title: entry.title, url: entry.url, annotations: entry._count.annotations })),
  };
}

export async function cleanDuplicateEntries(userId?: string): Promise<{ users: number; duplicates: number }> {
  const users = await db.user.findMany({ where: { id: userId }, select: { id: true } });
  let duplicates = 0;
  for (const user of users) {
    const entries = await db.entry.findMany({
      where: { userId: user.id },
      include: { tags: { select: { id: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const survivors = new Map<string, typeof entries[number]>();
    for (const entry of entries) {
      const key = comparableUrl(entry.url);
      const survivor = survivors.get(key);
      if (!survivor) { survivors.set(key, entry); continue; }
      const archived = survivor.archived || entry.archived;
      const archivedAt = survivor.archivedAt ?? entry.archivedAt;
      const starred = survivor.starred || entry.starred;
      const starredAt = survivor.starredAt ?? entry.starredAt;
      await db.$transaction([
        db.annotation.updateMany({ where: { entryId: entry.id, userId: user.id }, data: { entryId: survivor.id } }),
        db.entry.update({
          where: { id: survivor.id },
          data: {
            archived,
            archivedAt,
            starred,
            starredAt,
            tags: { connect: entry.tags.map(({ id }) => ({ id })) },
          },
        }),
      ]);
      await deleteEntriesWithMedia(user.id, { id: entry.id });
      Object.assign(survivor, { archived, archivedAt, starred, starredAt });
      duplicates += 1;
    }
  }
  return { users: users.length, duplicates };
}

function comparableUrl(value: string): string {
  const url = new URL(value);
  url.hash = "";
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}
