import { apiRoute } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { db } from "@/lib/db";

/** The account a token belongs to, so an app can tell when a new connection is a different account on the same server. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, username: true } });
  if (!user) return unauthorized();
  return Response.json(user, { headers: { "Cache-Control": "no-store" } });
}

export const GET = apiRoute(handleGET);
