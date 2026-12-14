import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { notFound } from "@/lib/api";
import { db } from "@/lib/db";

type RouteContext = { params: Promise<{ id: string }> };

/** Unsubscribes. Entries already imported from the feed stay in the library. */
export async function DELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const deleted = await db.feedSubscription.deleteMany({ where: { id, userId } });
  return deleted.count ? new Response(null, { status: 204 }) : notFound("Feed");
}
