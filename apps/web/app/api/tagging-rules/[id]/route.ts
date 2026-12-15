import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, notFound, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { taggingRuleInput } from "@/lib/tagging-rule-input";

type RouteContext = { params: Promise<{ id: string }> };

async function handlePATCH(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = taggingRuleInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const updated = await db.taggingRule.updateMany({ where: { id, userId }, data: parsed.data });
  if (!updated.count) return notFound("Tagging rule");
  return Response.json(await db.taggingRule.findUniqueOrThrow({ where: { id }, select: { id: true, rule: true, tags: true } }));
}

async function handleDELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const deleted = await db.taggingRule.deleteMany({ where: { id, userId } });
  return deleted.count ? new Response(null, { status: 204 }) : notFound("Tagging rule");
}

export const PATCH = apiRoute(handlePATCH);
export const DELETE = apiRoute(handleDELETE);
