import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { listBooks } from "@/lib/books";

/** The books passages were added to, most recent first. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json({ items: await listBooks(userId) });
}
