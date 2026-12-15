import { apiError } from "@/lib/api";
import { ArtifactRequestError } from "@/lib/ai/artifacts";
import { AskRequestError } from "@/lib/ai/ask";
import { AiProviderError, AiRefusalError } from "@/lib/ai/llm";
import { SourceNotFoundError, SourcesTooLongError } from "@/lib/ai/sources";
import { AiAccessError } from "@/lib/billing/entitlements";

/** The JSON error for a failed AI request, or null when the error is unexpected and should surface. */
export function aiErrorResponse(error: unknown): Response | null {
  if (error instanceof AiAccessError) {
    if (error.reason === "unavailable") return apiError(503, "unavailable", error.message, { feature: error.feature });
    if (error.reason === "busy") return apiError(429, "too_many_ai_requests", error.message, { feature: error.feature });
    return apiError(402, error.reason === "plan" ? "plan_required" : "credits_exhausted", error.message, { feature: error.feature });
  }
  if (error instanceof SourceNotFoundError) return apiError(404, "not_found", error.message);
  if (error instanceof ArtifactRequestError || error instanceof AskRequestError || error instanceof SourcesTooLongError) return apiError(400, "invalid_request", error.message);
  if (error instanceof AiRefusalError) return apiError(422, "declined", error.message);
  if (error instanceof AiProviderError) return apiError(502, "provider_error", error.message);
  return null;
}

/** The message a reader sees for any AI failure. */
export function aiErrorMessage(error: unknown): string {
  if (error instanceof AiAccessError || error instanceof SourceNotFoundError || error instanceof ArtifactRequestError || error instanceof AskRequestError
    || error instanceof SourcesTooLongError || error instanceof AiRefusalError || error instanceof AiProviderError) return error.message;
  return "Something went wrong. Nothing was charged; try again.";
}
