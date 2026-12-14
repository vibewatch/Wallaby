import { db } from "@/lib/db";
import { articleText } from "@/lib/listening/speech-plans";
import { clampProgress, PROGRESS_FINISHED } from "@/lib/reading-progress";

export type ProgressReport = { progress?: number; paragraph?: number; archive?: boolean };

/** How far a paragraph position is through the article: the paragraphs before it, as a fraction. */
export function paragraphProgress(paragraph: number, paragraphCount: number): number {
  if (paragraphCount <= 0) return 0;
  return clampProgress(Math.min(paragraph, paragraphCount) / paragraphCount);
}

/**
 * Records reading and listening progress. Reading progress only moves forward unless it is reset
 * to 0; the listening paragraph is stored as given (the listener may have gone back) and also
 * moves reading progress forward when it is further along. Returns null when the entry is not the
 * reader's.
 */
export async function recordProgress(userId: string, id: string, report: ProgressReport, now = new Date()) {
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { readingProgress: true, content: report.paragraph !== undefined } });
  if (!entry) return null;

  const candidates: number[] = [];
  if (report.progress !== undefined) candidates.push(clampProgress(report.progress));
  if (report.paragraph !== undefined) candidates.push(paragraphProgress(report.paragraph, articleText(entry.content ?? "").paragraphs.length));
  const reset = report.progress !== undefined && clampProgress(report.progress) === 0 && report.paragraph === undefined;
  const progress = candidates.length ? Math.max(...candidates) : null;

  if (report.paragraph !== undefined) {
    await db.entry.updateMany({ where: { id, userId }, data: { listenParagraph: report.paragraph, listenedAt: now } });
  }
  if (progress !== null && (reset || progress > 0)) {
    await db.entry.updateMany({
      where: { id, userId, ...(reset ? {} : { readingProgress: { lt: progress } }) },
      data: { readingProgress: progress, readingProgressAt: now },
    });
  }
  // Auto-archiving on completion is opt-in per request so a reader that merely
  // scrolls past the end never silently loses the entry from its unread view.
  if (report.archive) await db.entry.updateMany({
    where: { id, userId, archived: false, readingProgress: { gte: PROGRESS_FINISHED } },
    data: { archived: true, archivedAt: now },
  });

  return db.entry.findFirst({ where: { id, userId }, select: { id: true, readingProgress: true, archived: true, listenParagraph: true, listenedAt: true } });
}
