import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute } from "@/lib/api";
import { annotationsChangedSince } from "@/lib/annotation-sync";

/** `GET /api/annotations?since=ISO`: highlights created or edited since then, for note-taking sync. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const value = new URL(request.url).searchParams.get("since");
  const since = value ? new Date(value) : null;
  if (since && Number.isNaN(since.getTime())) return apiError(400, "invalid_request", "since must be an ISO 8601 date and time");
  return Response.json(await annotationsChangedSince(userId, since), { headers: { "cache-control": "private, no-store" } });
}

export const GET = apiRoute(handleGET);
