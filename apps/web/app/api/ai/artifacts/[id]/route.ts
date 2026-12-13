import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { notFound } from "@/lib/api";
import { removeAiMedia } from "@/lib/ai/media";
import { serializeArtifact } from "@/lib/ai/serialize";
import { db } from "@/lib/db";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId } });
  if (!artifact) return notFound("Artifact");
  return Response.json(serializeArtifact(artifact));
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId }, select: { id: true, mediaPath: true } });
  if (!artifact) return notFound("Artifact");
  await db.aiArtifact.delete({ where: { id: artifact.id } });
  await removeAiMedia(artifact.mediaPath);
  return new Response(null, { status: 204 });
}
