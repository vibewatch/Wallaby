import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { invalidRequest, notFound, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { clampProgress, PROGRESS_FINISHED } from "@/lib/reading-progress";

type Context = { params: Promise<{ id: string }> };

/**
 * Called repeatedly while an article is being read, so it stays deliberately
 * small: no revalidation or entry payload, and ownership-scoped writes that
 * only advance progress unless the reader explicitly resets it.
 */
export async function POST(request: Request, { params }: Context) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;

  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = z.object({ progress: z.number().min(0).max(1), archive: z.boolean().optional() }).strict().safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);

  const progress = clampProgress(parsed.data.progress);
  const now = new Date();
  await db.entry.updateMany({
    where: { id, userId, ...(progress === 0 ? {} : { readingProgress: { lt: progress } }) },
    data: { readingProgress: progress, readingProgressAt: now },
  });

  // Auto-archiving on completion is opt-in per request so a reader that merely
  // scrolls past the end never silently loses the entry from its unread view.
  if (parsed.data.archive) await db.entry.updateMany({
    where: { id, userId, archived: false, readingProgress: { gte: PROGRESS_FINISHED } },
    data: { archived: true, archivedAt: now },
  });

  const entry = await db.entry.findFirst({ where: { id, userId }, select: { readingProgress: true, archived: true } });
  if (!entry) return notFound("Entry");
  return Response.json({ id, readingProgress: entry.readingProgress, archived: entry.archived });
}
