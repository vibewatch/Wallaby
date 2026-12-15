import { z } from "zod";

import { apiRoute, invalidRequest, readJson } from "@/lib/api";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { addUnreadToQueue, listQueue, maximumBulk } from "@/lib/listening/queue";

const body = z.object({
  view: z.literal("unread"),
  tag: z.string().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(maximumBulk).optional(),
}).strict();

/** Queues the newest unread articles not queued yet. */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const json = await readJson(request);
  if (!json.ok) return json.response;
  const parsed = body.safeParse(json.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const added = await addUnreadToQueue(userId, parsed.data);
  return Response.json({ added, items: await listQueue(userId) });
}

export const POST = apiRoute(handlePOST);
