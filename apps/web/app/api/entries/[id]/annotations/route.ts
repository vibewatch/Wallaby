import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute, invalidRequest, notFound, jsonBodyLimits, readJson } from "@/lib/api";
import { annotationInput } from "@/lib/annotation-input";
import { createAnnotation, QuoteNotFoundError } from "@/lib/annotations";
import { db } from "@/lib/db";
import { serializeAnnotation } from "@/lib/entry-serializer";

type RouteContext = { params: Promise<{ id: string }> };

async function handleGET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { annotations: { orderBy: { createdAt: "asc" } } } });
  return entry ? Response.json(entry.annotations.map(serializeAnnotation)) : notFound("Entry");
}

async function handlePOST(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request, jsonBodyLimits.annotation);
  if (!body.ok) return body.response;
  const parsed = annotationInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { id: true, content: true } });
  if (!entry) return notFound("Entry");
  try {
    return Response.json(serializeAnnotation(await createAnnotation(userId, entry, parsed.data)), { status: 201 });
  } catch (error) {
    if (error instanceof QuoteNotFoundError) return apiError(422, "quote_not_found", error.message);
    throw error;
  }
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
