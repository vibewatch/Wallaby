import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { latestBriefing } from "@/lib/briefings";
import { apiRoute } from "@/lib/api";

/** The reader's most recent daily briefing, or null before the first. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json({ briefing: await latestBriefing(userId) });
}

export const GET = apiRoute(handleGET);
