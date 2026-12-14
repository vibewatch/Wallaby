import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { latestBriefing } from "@/lib/briefings";

/** The reader's most recent daily briefing, or null before the first. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json({ briefing: await latestBriefing(userId) });
}
