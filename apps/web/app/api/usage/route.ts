import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, readJson } from "@/lib/api";
import { recordUsage, usageEventsInput } from "@/lib/usage";

/**
 * `POST /api/usage` `{ events: [{ kind, entryId?, value?, feature? }] }` (at most 50): product
 * events from the apps and the web reader. Always 204; nothing is kept when the reader has
 * turned usage metrics off.
 */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = usageEventsInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  await recordUsage(userId, parsed.data.events);
  return new Response(null, { status: 204 });
}

export const POST = apiRoute(handlePOST);
