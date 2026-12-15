import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { apiRoute } from "@/lib/api";

async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const tags = await db.tag.findMany({ where: { userId }, include: { _count: { select: { entries: true } } }, orderBy: { label: "asc" } });
  return Response.json(tags.map((tag) => ({ id: tag.id, label: tag.label, slug: tag.slug, entryCount: tag._count.entries })));
}

export const GET = apiRoute(handleGET);
