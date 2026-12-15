import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, notFound, readJson } from "@/lib/api";
import { recordProgress } from "@/lib/listening/progress";

type Context = { params: Promise<{ id: string }> };

const body = z.object({
  progress: z.number().min(0).max(1).optional(),
  paragraph: z.number().int().min(0).max(1_000_000).optional(),
  archive: z.boolean().optional(),
}).strict().refine((value) => value.progress !== undefined || value.paragraph !== undefined, { message: "Give progress, paragraph, or both" });

/**
 * Called repeatedly while an article is being read or listened to, so it stays deliberately
 * small: no revalidation or entry payload, and ownership-scoped writes that only advance progress
 * unless the reader explicitly resets it.
 */
async function handlePOST(request: Request, { params }: Context) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;

  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);

  const entry = await recordProgress(userId, id, parsed.data);
  if (!entry) return notFound("Entry");
  return Response.json({ ...entry, listenedAt: entry.listenedAt?.toISOString() ?? null });
}

export const POST = apiRoute(handlePOST);
