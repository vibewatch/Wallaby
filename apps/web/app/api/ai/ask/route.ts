import { z } from "zod";

import { apiError, apiRoute, invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { askQuestion, clearThread, maximumQuestionLength, threadMessages, type AskTarget } from "@/lib/ai/ask";
import { aiErrorMessage, aiErrorResponse } from "@/lib/ai/http";
import { log } from "@/lib/log";

const id = z.string().min(1).max(100);
const tag = z.string().trim().min(1).max(100);
/** A date (`2026-12-01`) or a full ISO timestamp. */
const since = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).transform((value) => new Date(value));

const body = z.object({
  entryId: id.optional(),
  notebookId: id.optional(),
  library: z.object({ tag: tag.optional(), since: since.optional() }).strict().optional(),
  threadId: id.optional(),
  question: z.string().min(1).max(maximumQuestionLength),
}).strict().refine((value) => [value.entryId, value.notebookId, value.library].filter(Boolean).length === 1, { message: "Give an entryId, a notebookId, or a library" });

const threadQuery = z.object({
  entryId: id.optional(),
  notebookId: id.optional(),
  library: z.literal("1").optional(),
  tag: tag.optional(),
}).strict().refine((value) => [value.entryId, value.notebookId, value.library].filter(Boolean).length === 1, { message: "Give an entryId, a notebookId, or library=1" })
  .refine((value) => !value.tag || value.library, { message: "A tag narrows only a library conversation" });

/** The conversation a query names: `?entryId=`, `?notebookId=`, or `?library=1[&tag=]`. */
function queryTarget(request: Request): { ok: true; target: AskTarget } | { ok: false; response: Response } {
  const parsed = threadQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return { ok: false, response: invalidRequest(parsed.error) };
  const { entryId, notebookId, library, tag: libraryTag } = parsed.data;
  return { ok: true, target: library ? { library: { tag: libraryTag } } : { entryId, notebookId } };
}

/** The reader's conversation about an entry, a notebook, or the library (per tag), oldest message first. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const query = queryTarget(request);
  if (!query.ok) return query.response;
  return Response.json(await threadMessages(userId, query.target), { headers: { "Cache-Control": "no-store" } });
}

/** Starts that conversation over. */
async function handleDELETE(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const query = queryTarget(request);
  if (!query.ok) return query.response;
  await clearThread(userId, query.target);
  return new Response(null, { status: 204 });
}

/**
 * Answers a question about an entry, a notebook, or the reader's library as newline-delimited
 * JSON: `delta` events while the answer is written, then `done` with the saved message, or `error`.
 */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const { entryId, notebookId, library, threadId, question } = parsed.data;
  if (library?.since && Number.isNaN(library.since.getTime())) return apiError(400, "invalid_request", "library.since is not a valid date");

  const encoder = new TextEncoder();
  let started = false;
  let failure: unknown = null;
  // Errors before the first word (no plan, no credits) answer with a status code; later ones arrive as an event.
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await askQuestion(userId, { entryId, notebookId, library }, question, (text) => { started = true; send({ type: "delta", text }); }, { threadId });
        send({ type: "done", threadId: result.threadId, message: result.message });
      } catch (error) {
        failure = error;
        if (!aiErrorResponse(error)) log("error", "ai.ask.failed", { threadId }, error);
        send({ type: "error", message: aiErrorMessage(error) });
      } finally {
        controller.close();
      }
    },
  });
  // Read the first chunk so a refusal before any text can still be a proper HTTP error.
  const reader = stream.getReader();
  const first = await reader.read();
  if (!started && failure) {
    const response = aiErrorResponse(failure);
    if (response) return response;
  }
  const rest = new ReadableStream<Uint8Array>({
    start(controller) { if (!first.done && first.value) controller.enqueue(first.value); if (first.done) controller.close(); },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() { void reader.cancel(); },
  });
  return new Response(rest, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}

export const GET = apiRoute(handleGET);
export const DELETE = apiRoute(handleDELETE);
export const POST = apiRoute(handlePOST);
