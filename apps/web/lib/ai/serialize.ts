import type { AiArtifact } from "@prisma/client";

/** An artifact as the API and the reader's UI see it; media is fetched from its own URL. */
export function serializeArtifact(artifact: AiArtifact) {
  return {
    id: artifact.id,
    kind: artifact.kind,
    status: artifact.status,
    title: artifact.title,
    entryId: artifact.entryId,
    notebookId: artifact.notebookId,
    language: artifact.language,
    content: artifact.status === "ready" ? artifact.content : null,
    mediaUrl: artifact.status === "ready" && artifact.mediaPath ? `/api/ai/artifacts/${artifact.id}/media` : null,
    mediaType: artifact.mediaType,
    durationMs: artifact.durationMs,
    error: artifact.error,
    credits: artifact.credits,
    createdAt: artifact.createdAt.toISOString(),
    completedAt: artifact.completedAt?.toISOString() ?? null,
  };
}

export type SerializedArtifact = ReturnType<typeof serializeArtifact>;
