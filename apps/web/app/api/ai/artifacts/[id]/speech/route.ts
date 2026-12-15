import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute, notFound } from "@/lib/api";
import { onDeviceVoiceInstalled } from "@/lib/ai/availability";
import { aiErrorResponse } from "@/lib/ai/http";
import { AiAccessError, assertEntitled } from "@/lib/billing/entitlements";
import { db } from "@/lib/db";
import { matchesTag, planPodcast, podcastSegments, segmentsHash, speechConfig, speechModel } from "@/lib/listening/speech-plans";

/**
 * Speech plans for every turn of an audio overview, with the host's and the guest's voices, so an
 * app that runs the natural voice itself can perform the script. Only the owner's ready audio
 * overviews; never arbitrary text.
 */
async function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId }, select: { id: true, kind: true, status: true, content: true } });
  if (!artifact) return notFound("Artifact");
  if (artifact.kind !== "audio_overview") return apiError(400, "invalid_request", "Only audio overviews have a speech plan");

  try {
    if (!onDeviceVoiceInstalled()) throw new AiAccessError("unavailable", "The natural voice is not installed on this server.", "narration");
    await assertEntitled(userId, "narration", 0);
  } catch (error) {
    const response = aiErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const segments = artifact.status === "ready" ? podcastSegments(artifact.content) : null;
  if (!segments) return apiError(409, "not_ready", "This audio overview is not ready yet");
  const etag = `"${segmentsHash(segments).slice(0, 32)}"`;
  const headers = { etag, "cache-control": "private, no-store" };
  if (matchesTag(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });

  const config = await speechConfig();
  const plan = await planPodcast(artifact.id, segments, config);
  return Response.json({ artifactId: artifact.id, model: speechModel, sampleRate: config.sample_rate ?? 24_000, ...plan }, { headers });
}

export const GET = apiRoute(handleGET);
