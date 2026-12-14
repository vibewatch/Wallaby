import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { entryApiSelect, serializeAnnotation, serializeEntry } from "@/lib/entry-serializer";

/** At most this many highlights per sync page; `next` continues from the last one returned. */
const annotationSyncLimit = 500;

/** Deleted highlights are reported to sync for this long; a client away longer syncs everything again. */
const deletionRetentionDays = 90;

/**
 * Deletes the reader's highlights that match `where` and remembers them for sync. Returns how many
 * were deleted.
 */
export async function deleteAnnotations(userId: string, where: Prisma.AnnotationWhereInput, now = new Date()) {
  return db.$transaction(async (tx) => {
    const doomed = await tx.annotation.findMany({ where: { ...where, userId }, select: { id: true, entryId: true } });
    if (!doomed.length) return 0;
    await tx.annotation.deleteMany({ where: { id: { in: doomed.map(({ id }) => id) } } });
    await tx.annotationDeletion.createMany({ data: doomed.map(({ id, entryId }) => ({ id, entryId, userId, deletedAt: now })) });
    await tx.annotationDeletion.deleteMany({ where: { userId, deletedAt: { lt: new Date(now.getTime() - deletionRetentionDays * 86_400_000) } } });
    return doomed.length;
  });
}

/**
 * Highlights created or edited after `since` (all of them without it), oldest change first, each
 * with its entry, and, with `since`, the highlights deleted after it (`{ id, entryId, deletedAt }`).
 * `next` is the `since` for the following call: the time of the last change returned, or `since`
 * itself when nothing changed. A page never ends in the middle of highlights that share a change
 * time, so continuing with `next` neither skips nor repeats any.
 */
export async function annotationsChangedSince(userId: string, since: Date | null, limit = annotationSyncLimit) {
  const rows = await db.annotation.findMany({
    where: { userId, ...(since ? { updatedAt: { gt: since } } : {}) },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: limit + 1,
    include: { entry: { select: entryApiSelect } },
  });
  let page = rows.slice(0, limit);
  if (rows.length > limit) {
    const boundary = page.at(-1)!.updatedAt;
    const whole = page.filter((annotation) => annotation.updatedAt < boundary);
    // A single instant with more than a page of changes (a bulk import) is returned whole.
    page = whole.length ? whole : await db.annotation.findMany({ where: { userId, updatedAt: boundary }, orderBy: { id: "asc" }, include: { entry: { select: entryApiSelect } } });
  }
  const lastChange = page.at(-1)?.updatedAt;
  // Deletions up to the page's end when there is more to come, otherwise all of them.
  const deletions = since
    ? await db.annotationDeletion.findMany({
        where: { userId, deletedAt: { gt: since, ...(rows.length > limit && lastChange ? { lte: lastChange } : {}) } },
        orderBy: [{ deletedAt: "asc" }, { id: "asc" }],
      })
    : [];
  const times = [since, lastChange, deletions.at(-1)?.deletedAt].filter((time): time is Date => Boolean(time));
  const last = times.length ? new Date(Math.max(...times.map((time) => time.getTime()))) : new Date(0);
  return {
    items: page.map(({ entry, ...annotation }) => ({ ...serializeAnnotation(annotation), entry: serializeEntry(entry) })),
    deleted: deletions.map(({ id, entryId, deletedAt }) => ({ id, entryId, deletedAt: deletedAt.toISOString() })),
    next: last.toISOString(),
  };
}
