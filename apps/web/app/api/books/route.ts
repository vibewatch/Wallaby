import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { listBooks } from "@/lib/books";
import { apiRoute } from "@/lib/api";

/** The books passages were added to, most recent first. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json({ items: await listBooks(userId) });
}

export const GET = apiRoute(handleGET);
