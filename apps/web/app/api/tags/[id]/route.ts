import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, notFound } from "@/lib/api";
import { db } from "@/lib/db";

type RouteContext = { params: Promise<{ id: string }> };

/** Deletes a tag and removes it from every entry; the entries themselves are kept. */
async function handleDELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const deleted = await db.tag.deleteMany({ where: { id, userId } });
  return deleted.count ? new Response(null, { status: 204 }) : notFound("Tag");
}

export const DELETE = apiRoute(handleDELETE);
