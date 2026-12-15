import { z } from "zod";

import { apiRoute, invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { addToQueue, clearQueue, listQueue } from "@/lib/listening/queue";
import { queueErrorResponse } from "@/lib/listening/queue-http";

const body = z.object({
  entryId: z.string().min(1).max(100).optional(),
  artifactId: z.string().min(1).max(100).optional(),
  at: z.enum(["next", "end"]).optional(),
}).strict().refine((value) => Boolean(value.entryId) !== Boolean(value.artifactId), { message: "Give an entryId or an artifactId" });

async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  return Response.json({ items: await listQueue(userId) });
}

/** Queues an article or an audio overview; `201` when added, `200` when it was already queued. */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  try {
    const { item, created } = await addToQueue(userId, parsed.data, parsed.data.at);
    return Response.json(item, { status: created ? 201 : 200 });
  } catch (error) {
    const response = queueErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

async function handleDELETE(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  await clearQueue(userId);
  return new Response(null, { status: 204 });
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
export const DELETE = apiRoute(handleDELETE);
