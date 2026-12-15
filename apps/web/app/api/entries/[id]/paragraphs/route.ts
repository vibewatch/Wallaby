import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, notFound } from "@/lib/api";
import { articleParagraphs } from "@/lib/ai/sources";
import { db } from "@/lib/db";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * `GET /api/entries/:id/paragraphs` → `{ paragraphs }`: the article's readable paragraphs, the
 * split the speech plan, highlight anchors, and translations index into. No plan needed.
 */
async function handleGET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { content: true } });
  if (!entry) return notFound("Entry");
  return Response.json({ paragraphs: articleParagraphs(entry.content) }, { headers: { "cache-control": "private, no-store" } });
}

export const GET = apiRoute(handleGET);
