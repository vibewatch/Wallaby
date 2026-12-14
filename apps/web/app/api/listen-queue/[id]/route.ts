import { z } from "zod";

import { invalidRequest, notFound, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { listQueue, moveQueueItem, removeQueueItem } from "@/lib/listening/queue";
import { queueErrorResponse } from "@/lib/listening/queue-http";

type Context = { params: Promise<{ id: string }> };

const body = z.object({ index: z.number().int().min(0).max(100_000) }).strict();

/** Moves an item to a 0-based index and returns the whole queue. */
export async function PATCH(request: Request, { params }: Context) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  try {
    await moveQueueItem(userId, id, parsed.data.index);
  } catch (error) {
    const response = queueErrorResponse(error);
    if (response) return response;
    throw error;
  }
  return Response.json({ items: await listQueue(userId) });
}

export async function DELETE(request: Request, { params }: Context) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await params;
  if (!(await removeQueueItem(userId, id))) return notFound("Queue item");
  return new Response(null, { status: 204 });
}
