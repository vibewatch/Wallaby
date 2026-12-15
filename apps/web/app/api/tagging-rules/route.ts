import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { taggingRuleInput } from "@/lib/tagging-rule-input";

/** Lists rules; `?download=1` returns the portable `{ rule, tags }[]` file the settings page imports. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const rules = await db.taggingRule.findMany({ where: { userId }, select: { id: true, rule: true, tags: true }, orderBy: { createdAt: "asc" } });
  if (!new URL(request.url).searchParams.has("download")) return Response.json(rules);
  return Response.json(rules.map(({ rule, tags }) => ({ rule, tags })), {
    headers: { "content-disposition": 'attachment; filename="wallaby-tagging-rules.json"', "x-content-type-options": "nosniff" },
  });
}

async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = taggingRuleInput.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const rule = await db.taggingRule.create({ data: { userId, ...parsed.data }, select: { id: true, rule: true, tags: true } });
  return Response.json(rule, { status: 201 });
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
