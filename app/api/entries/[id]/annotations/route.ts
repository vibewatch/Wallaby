import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { invalidRequest, notFound, readJson } from "@/lib/api";
import { annotationInput } from "@/lib/annotation-input";
import { db } from "@/lib/db";
import { serializeAnnotation } from "@/lib/entry-serializer";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { annotations: { orderBy: { createdAt: "asc" } } } });
  return entry ? Response.json(entry.annotations.map(serializeAnnotation)) : notFound("Entry");
}

export async function POST(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = annotationInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const entry = await db.entry.findFirst({ where: { id, userId }, select: { id: true } });
  if (!entry) return notFound("Entry");
  const annotation = await db.annotation.create({ data: { userId, entryId: entry.id, ...parsed.data } });
  return Response.json(serializeAnnotation(annotation), { status: 201 });
}
