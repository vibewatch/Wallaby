import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { dailyReview } from "@/lib/review";
import { apiRoute } from "@/lib/api";

/** The day's highlight review: due highlights, with their article and paragraph. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json(await dailyReview(userId));
}

export const GET = apiRoute(handleGET);
