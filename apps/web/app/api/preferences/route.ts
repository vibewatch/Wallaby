import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { invalidRequest, readJson } from "@/lib/api";
import { setUsageMetrics, usageMetricsEnabled } from "@/lib/usage-preferences";

/**
 * The reader's app-facing preferences. This branch serves `usageMetrics`; the other fields of the
 * contract (`autoArchiveListened`, `briefing`, `translationLanguage`) join the same object.
 */
const preferenceChanges = z.object({ usageMetrics: z.boolean().optional() }).strict();

async function preferences(userId: string) {
  return { usageMetrics: await usageMetricsEnabled(userId) };
}

export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json(await preferences(userId), { headers: { "cache-control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = preferenceChanges.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  if (parsed.data.usageMetrics !== undefined) await setUsageMetrics(userId, parsed.data.usageMetrics);
  return Response.json(await preferences(userId));
}
