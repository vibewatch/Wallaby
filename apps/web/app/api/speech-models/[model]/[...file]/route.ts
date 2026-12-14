import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, notFound } from "@/lib/api";
import { aiErrorResponse } from "@/lib/ai/http";
import { assertEntitled } from "@/lib/billing/entitlements";
import { speechModelPath, speechModelStream } from "@/lib/ondevice-tts/model-store";

/**
 * A file of an on-device speech model (`/api/speech-models/kokoro-82m-v1.1-zh-int8/model.onnx`,
 * `…/voices/zf_001.bin`), from this server's checked copy. The first request for a file fetches it
 * from its pinned source, so it can take a minute. The response carries the file's SHA-256, which
 * the client checks again; the ETag is the hash, so a client that has the file gets a 304. Open to
 * the same accounts as the speech plans.
 */
export async function GET(request: Request, { params }: { params: Promise<{ model: string; file: string[] }> }) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  try {
    await assertEntitled(userId, "narration", 0);
  } catch (error) {
    const response = aiErrorResponse(error);
    if (response) return response;
    throw error;
  }

  const { model, file } = await params;
  const name = file.join("/");
  let found: Awaited<ReturnType<typeof speechModelPath>>;
  try {
    found = await speechModelPath(model, name);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "speech_model.fetch_failed", model, file: name, message: error instanceof Error ? error.message : String(error) }));
    return apiError(502, "model_unavailable", "This server could not fetch the speech model; try again later.");
  }
  if (!found) return notFound("Speech model file");
  const headers = {
    etag: `"${found.file.sha256}"`,
    "x-content-sha256": found.file.sha256,
    "cache-control": "private, no-cache",
  };
  if (request.headers.get("if-none-match")?.split(",").some((tag) => tag.trim() === headers.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(speechModelStream(found.path), {
    headers: { ...headers, "content-type": "application/octet-stream", "content-length": String(found.file.bytes) },
  });
}
