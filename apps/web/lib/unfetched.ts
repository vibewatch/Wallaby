import { db } from "@/lib/db";
import { isTransientStatus, reloadEntry } from "@/lib/entries";

/** How long a link saved without its article keeps being tried again, and how often. */
const retryForMs = 3 * 24 * 60 * 60_000;
const retryEveryMs = 60 * 60_000;
const batch = 20;

/**
 * Fetches again links that were saved while their site was failing or limiting requests (or the
 * network was down), at most hourly for three days. A refused page (HTTP 401/403) is not retried:
 * the reader can fetch it again, or save the page's content from the browser. Returns how many
 * articles arrived.
 */
export async function retryUnfetchedEntries(now = new Date()): Promise<{ tried: number; fetched: number }> {
  const candidates = await db.entry.findMany({
    where: {
      isNotParsed: true, content: "", originalPath: null, extractionError: { not: null },
      createdAt: { gt: new Date(now.getTime() - retryForMs) },
      updatedAt: { lt: new Date(now.getTime() - retryEveryMs) },
    },
    select: { id: true, userId: true, httpStatus: true },
    orderBy: { updatedAt: "asc" },
    take: batch * 5,
  });
  const due = candidates.filter((entry) => entry.httpStatus === null || isTransientStatus(entry.httpStatus)).slice(0, batch);
  let fetched = 0;
  for (const entry of due) {
    try {
      const reloaded = await reloadEntry(entry.userId, entry.id);
      if (reloaded.content) fetched += 1;
    } catch {
      // Still failing: mark the attempt, so the next one waits its turn.
      await db.entry.updateMany({ where: { id: entry.id }, data: { updatedAt: now } });
    }
  }
  return { tried: due.length, fetched };
}
