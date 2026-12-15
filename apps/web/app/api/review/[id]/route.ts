import { z } from "zod";

import { apiRoute, invalidRequest, notFound, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { recordReview, ReviewNotFoundError } from "@/lib/review";

type RouteContext = { params: Promise<{ id: string }> };

const answer = z.object({ result: z.enum(["remembered", "again"]) }).strict();

/** Records "remembered" or "again" for one highlight, and returns when it is next due. */
async function handlePOST(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = answer.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  try {
    return Response.json(await recordReview(userId, id, parsed.data.result));
  } catch (error) {
    if (error instanceof ReviewNotFoundError) return notFound("Annotation");
    throw error;
  }
}

export const POST = apiRoute(handlePOST);
