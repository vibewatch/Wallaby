import { z } from "zod";

import { invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { askQuestion, maximumQuestionLength } from "@/lib/ai/ask";
import { aiErrorMessage, aiErrorResponse } from "@/lib/ai/http";

const body = z.object({
  entryId: z.string().min(1).max(100).optional(),
  notebookId: z.string().min(1).max(100).optional(),
  question: z.string().min(1).max(maximumQuestionLength),
}).strict().refine((value) => Boolean(value.entryId) !== Boolean(value.notebookId), { message: "Give an entryId or a notebookId" });

/**
 * Answers a question about an entry or a notebook as newline-delimited JSON: `delta` events while
 * the answer is written, then `done` with the saved message, or `error`.
 */
export async function POST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const { entryId, notebookId, question } = parsed.data;

  const encoder = new TextEncoder();
  let started = false;
  let failure: unknown = null;
  // Errors before the first word (no plan, no credits) answer with a status code; later ones arrive as an event.
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        const result = await askQuestion(userId, { entryId, notebookId }, question, (text) => { started = true; send({ type: "delta", text }); });
        send({ type: "done", threadId: result.threadId, message: result.message });
      } catch (error) {
        failure = error;
        if (!aiErrorResponse(error)) console.error(JSON.stringify({ level: "error", event: "ai.ask.failed", service: "wallaby", errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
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
