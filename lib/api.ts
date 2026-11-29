import type { z } from "zod";

/** Every API failure has the same shape: `{ "error": { "code", "message", "details"? } }`. */
export function apiError(status: number, code: string, message: string, details?: unknown): Response {
  return Response.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, { status });
}

export function notFound(resource: string): Response {
  return apiError(404, "not_found", `${resource} not found`);
}

export function invalidRequest(error: z.ZodError): Response {
  return apiError(400, "invalid_request", "The request body or parameters are invalid", error.issues.map(({ path, message }) => ({ path: path.join("."), message })));
}

/**
 * The API accepts JSON bodies only. Besides keeping one input format, this
 * means a cross-site HTML form cannot submit to it without a CORS preflight.
 */
export async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") return { ok: false, response: apiError(415, "unsupported_media_type", "Send the request body as application/json") };
  try { return { ok: true, value: await request.json() }; }
  catch { return { ok: false, response: apiError(400, "invalid_json", "The request body is not valid JSON") }; }
}
