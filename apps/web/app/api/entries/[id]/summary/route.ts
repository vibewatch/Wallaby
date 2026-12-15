import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { processArtifact, requestArtifact } from "@/lib/ai/artifacts";
import { aiErrorResponse } from "@/lib/ai/http";
import { serializeArtifact } from "@/lib/ai/serialize";
import { apiError, apiRoute } from "@/lib/api";

/** The entry's summary: made once, then returned from the library. Waits for a new one to finish. */
async function handlePOST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  try {
    let artifact = await requestArtifact(userId, "summary", { entryId: id });
    if (artifact.status === "queued") artifact = (await processArtifact(artifact.id)) ?? artifact;
    if (artifact.status === "failed") return apiError(502, "provider_error", artifact.error ?? "The summary could not be made");
    return Response.json(serializeArtifact(artifact), { status: artifact.status === "ready" ? 200 : 202 });
  } catch (error) {
    const response = aiErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

export const POST = apiRoute(handlePOST);
