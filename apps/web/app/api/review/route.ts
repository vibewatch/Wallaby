import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { dailyReview } from "@/lib/review";

/** The day's highlight review: due highlights, with their article and paragraph. */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json(await dailyReview(userId));
}
