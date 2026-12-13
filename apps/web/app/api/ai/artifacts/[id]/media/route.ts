import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { notFound } from "@/lib/api";
import { aiMediaFile, parseRange } from "@/lib/ai/media";
import { db } from "@/lib/db";

/** Generated audio or an illustration, only for its owner, with byte ranges so audio can seek. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const artifact = await db.aiArtifact.findFirst({ where: { id, userId, status: "ready", mediaPath: { not: null } }, select: { mediaPath: true, mediaType: true, kind: true } });
  if (!artifact?.mediaPath) return notFound("Media");
  const file = await aiMediaFile(artifact.mediaPath).catch(() => null);
  if (!file) return notFound("Media");
  const headers = new Headers({
    "Content-Type": artifact.mediaType ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename="wallaby-${artifact.kind}.${artifact.mediaType === "image/webp" ? "webp" : "mp3"}"`,
  });
  const range = parseRange(request.headers.get("range"), file.size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
  if (range) {
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
    headers.set("Content-Length", String(range.end - range.start + 1));
    return new Response(Readable.toWeb(createReadStream(file.path, range)) as ReadableStream, { status: 206, headers });
  }
  headers.set("Content-Length", String(file.size));
  return new Response(Readable.toWeb(createReadStream(file.path)) as ReadableStream, { status: 200, headers });
}
