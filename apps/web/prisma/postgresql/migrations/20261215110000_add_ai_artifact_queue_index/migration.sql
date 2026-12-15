-- The AI worker takes the least recently changed queued item.
CREATE INDEX "AiArtifact_status_updatedAt_idx" ON "AiArtifact"("status", "updatedAt");
