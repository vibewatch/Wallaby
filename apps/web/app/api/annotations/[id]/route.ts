import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, notFound, jsonBodyLimits, readJson } from "@/lib/api";
import { annotationChanges } from "@/lib/annotation-input";
import { deleteAnnotations } from "@/lib/annotation-sync";
import { db } from "@/lib/db";
import { serializeAnnotation } from "@/lib/entry-serializer";

type RouteContext = { params: Promise<{ id: string }> };

async function handlePATCH(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request, jsonBodyLimits.annotation);
  if (!body.ok) return body.response;
  const parsed = annotationChanges.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const updated = await db.annotation.updateMany({ where: { id, userId }, data: parsed.data });
  if (!updated.count) return notFound("Annotation");
  return Response.json(serializeAnnotation(await db.annotation.findUniqueOrThrow({ where: { id } })));
}

async function handleDELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  return (await deleteAnnotations(userId, { id })) ? new Response(null, { status: 204 }) : notFound("Annotation");
}

export const PATCH = apiRoute(handlePATCH);
export const DELETE = apiRoute(handleDELETE);
