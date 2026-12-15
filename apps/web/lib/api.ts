import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";

import { log } from "@/lib/log";
import { httpDuration, httpRequests, routePattern } from "@/lib/metrics";
import { currentRequestId, requestContextFor, requestIdHeader, runWithRequestContext } from "@/lib/request-context";

/** An API request slower than this is logged as a warning. */
const slowRequestSeconds = 2.5;

/**
 * Every API failure has the same shape: `{ "error": { "code", "message", "details"?, "requestId"? } }`.
 * `requestId` names the request in the server's logs.
 */
export function apiError(status: number, code: string, message: string, details?: unknown): Response {
  const requestId = currentRequestId();
  return Response.json({ error: { code, message, ...(details === undefined ? {} : { details }), ...(requestId ? { requestId } : {}) } }, { status });
}

/**
 * Thrown by helpers that decide a request's answer before its handler does (an API token
 * without the access the method needs); `apiRoute` answers with [response].
 */
export class ApiResponseError extends Error {
  constructor(readonly response: Response) { super(`API request answered with ${response.status}`); }
}

/** The response with its `X-Request-Id`; a response whose headers are immutable (a redirect) is copied. */
function withRequestIdHeader(response: Response, requestId: string): Response {
  try {
    response.headers.set(requestIdHeader, requestId);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set(requestIdHeader, requestId);
    return copy;
  }
}

/**
 * Wraps an API route handler: the request gets an id (the client's valid `X-Request-Id`, or a
 * new one) that its log lines and error bodies carry and the response echoes. An unexpected
 * failure is logged and answered with a 500 in the usual error shape.
 */
export function apiRoute<Request_ extends Request, Rest extends unknown[]>(handler: (request: Request_, ...rest: Rest) => Response | Promise<Response>): (request: Request_, ...rest: Rest) => Promise<Response> {
  return (request, ...rest) => {
    const context = requestContextFor(request);
    return runWithRequestContext(context, async () => {
      const started = performance.now();
      const route = routePattern(new URL(request.url).pathname);
      let response: Response;
      try {
        response = await handler(request, ...rest);
      } catch (error) {
        // Next.js's own control flow (notFound, redirect, dynamic rendering bailouts) is not a failure.
        unstable_rethrow(error);
        if (error instanceof ApiResponseError) response = error.response;
        else {
          log("error", "request.failed", { method: request.method, route }, error);
          response = apiError(500, "internal_error", "Something went wrong on the server. Try again.");
        }
      }
      // Until the handler returns: a streamed body may take longer to finish.
      const seconds = (performance.now() - started) / 1000;
      httpRequests.inc({ method: request.method, route, status: String(response.status) });
      httpDuration.observe({ method: request.method, route }, seconds);
      log(seconds >= slowRequestSeconds ? "warn" : "debug", seconds >= slowRequestSeconds ? "request.slow" : "request.completed", { method: request.method, route, status: response.status, durationMs: Math.round(seconds * 1000) });
      return withRequestIdHeader(response, context.requestId);
    });
  };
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
