import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute, invalidRequest, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { FeedNotFoundError, serializeFeed, subscribeToFeed } from "@/lib/feeds/subscriptions";

/** The reader's feed subscriptions, by title. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const subscriptions = await db.feedSubscription.findMany({ where: { userId }, orderBy: [{ title: "asc" }, { createdAt: "asc" }] });
  return Response.json({ items: subscriptions.map(serializeFeed) });
}

const subscribe = z.object({
  url: z.string().trim().min(1).max(2_000),
  tags: z.union([z.array(z.string().max(120)).max(50), z.string().max(6_000)]).optional(),
}).strict();

/**
 * Subscribes to a feed, or to the feed a page links to. The latest items are imported at once;
 * 201 for a new subscription, 200 when it already existed.
 */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = subscribe.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  try {
    const { subscription, created } = await subscribeToFeed(userId, parsed.data);
    return Response.json(serializeFeed(subscription), { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof FeedNotFoundError) return apiError(422, "feed_not_found", error.message);
    return apiError(422, "feed_unavailable", `The feed could not be fetched: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
