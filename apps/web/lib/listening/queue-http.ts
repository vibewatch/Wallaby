import { apiError } from "@/lib/api";
import { QueueError } from "@/lib/listening/queue";

/** The JSON error for a queue request, or null when the error is unexpected. */
export function queueErrorResponse(error: unknown): Response | null {
  if (error instanceof QueueError) return apiError(error.code === "not_found" ? 404 : 400, error.code, error.message);
  return null;
}
