import { db } from "@/lib/db";
import { entryApiSelect, serializeAnnotation, serializeEntry } from "@/lib/entry-serializer";

/** At most this many highlights per sync page; `next` continues from the last one returned. */
export const annotationSyncLimit = 500;

/**
 * Highlights created or edited after `since` (all of them without it), oldest change first, each
 * with its entry. `next` is the `since` for the following call: the time of the last change returned,
 * or `since` itself when nothing changed. A page never ends in the middle of highlights that share a
 * change time, so continuing with `next` neither skips nor repeats any.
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
  const last = page.at(-1)?.updatedAt ?? since;
  return {
    items: page.map(({ entry, ...annotation }) => ({ ...serializeAnnotation(annotation), entry: serializeEntry(entry) })),
    next: (last ?? new Date(0)).toISOString(),
  };
}
