import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, notFound } from "@/lib/api";
import { removeAiMedia } from "@/lib/ai/media";
import { invalidateStaleTranslations } from "@/lib/ai/artifacts";
import { serializeArtifact } from "@/lib/ai/serialize";
import { db } from "@/lib/db";

async function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId } });
  if (!artifact) return notFound("Artifact");
  if (artifact.kind === "translation" && artifact.entryId) {
    await invalidateStaleTranslations(userId, artifact.entryId);
    const current = await db.aiArtifact.findFirst({ where: { id, userId } });
    if (!current) return notFound("Artifact");
    return Response.json(serializeArtifact(current));
  }
  return Response.json(serializeArtifact(artifact));
}

async function handleDELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId }, select: { id: true, mediaPath: true } });
  if (!artifact) return notFound("Artifact");
  await db.aiArtifact.delete({ where: { id: artifact.id } });
  await removeAiMedia(artifact.mediaPath);
  return new Response(null, { status: 204 });
}

export const GET = apiRoute(handleGET);
export const DELETE = apiRoute(handleDELETE);
