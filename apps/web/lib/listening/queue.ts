/**
 * The listen queue: articles and audio overviews to hear one after another, shared by every
 * device. Positions are integers with gaps, so adding or moving an item usually writes one row;
 * when a gap runs out, the reader's queue is renumbered.
 */
import type { Prisma } from "@prisma/client";

import { serializeArtifact } from "@/lib/ai/serialize";
import { db } from "@/lib/db";
import { entryApiSelect, serializeEntry } from "@/lib/entry-serializer";

export const positionGap = 1024;
export const maximumBulk = 100;

export class QueueError extends Error {
  constructor(readonly code: "not_found" | "invalid_request", message: string) {
    super(message);
    this.name = "QueueError";
  }
}

const itemInclude = {
  entry: { select: entryApiSelect },
  artifact: true,
} satisfies Prisma.ListenQueueItemInclude;

type ItemRow = Prisma.ListenQueueItemGetPayload<{ include: typeof itemInclude }>;

function serializeItem(item: ItemRow, index: number) {
  return {
    id: item.id,
    position: index,
    addedAt: item.addedAt.toISOString(),
    entry: item.entry ? serializeEntry(item.entry) : null,
    artifact: item.artifact ? serializeArtifact(item.artifact) : null,
  };
}

export type QueueItem = ReturnType<typeof serializeItem>;

/** The reader's queue in order; `position` is each item's 0-based place in it. */
export async function listQueue(userId: string): Promise<QueueItem[]> {
  const rows = await db.listenQueueItem.findMany({ where: { userId }, include: itemInclude, orderBy: [{ position: "asc" }, { addedAt: "asc" }] });
  return rows.map(serializeItem);
}

async function itemById(userId: string, id: string): Promise<QueueItem> {
  const items = await listQueue(userId);
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new QueueError("not_found", "Queue item not found");
  return item;
}

async function edge(userId: string, side: "first" | "last"): Promise<number | null> {
  const row = await db.listenQueueItem.findFirst({ where: { userId }, orderBy: { position: side === "first" ? "asc" : "desc" }, select: { position: true } });
  return row?.position ?? null;
}

/**
 * Adds an article or an audio overview, at the end or next (the front). Something already queued
 * is not added twice; asking for it `next` moves it to the front.
 */
export async function addToQueue(userId: string, target: { entryId?: string; artifactId?: string }, at: "next" | "end" = "end"): Promise<{ item: QueueItem; created: boolean }> {
  if (Boolean(target.entryId) === Boolean(target.artifactId)) throw new QueueError("invalid_request", "Give an entryId or an artifactId");
  if (target.entryId) {
    const entry = await db.entry.findFirst({ where: { id: target.entryId, userId }, select: { id: true } });
    if (!entry) throw new QueueError("not_found", "Entry not found");
  } else {
    const artifact = await db.aiArtifact.findFirst({ where: { id: target.artifactId, userId }, select: { kind: true, status: true } });
    if (!artifact) throw new QueueError("not_found", "Artifact not found");
    if (artifact.kind !== "audio_overview") throw new QueueError("invalid_request", "Only audio overviews can be listened to");
    if (artifact.status === "failed") throw new QueueError("invalid_request", "This audio overview failed; make it again first");
  }

  const where = target.entryId ? { userId_entryId: { userId, entryId: target.entryId } } : { userId_artifactId: { userId, artifactId: target.artifactId! } };
  const existing = await db.listenQueueItem.findUnique({ where });
  if (existing) {
    if (at === "next") await moveQueueItem(userId, existing.id, 0);
    return { item: await itemById(userId, existing.id), created: false };
  }
  const position = at === "next" ? ((await edge(userId, "first")) ?? positionGap) - positionGap : ((await edge(userId, "last")) ?? 0) + positionGap;
  try {
    const created = await db.listenQueueItem.create({ data: { userId, entryId: target.entryId ?? null, artifactId: target.artifactId ?? null, position } });
    return { item: await itemById(userId, created.id), created: true };
  } catch (error) {
    // Added by another request at the same moment.
    if (error instanceof Error && "code" in error && error.code === "P2002") {
      const raced = await db.listenQueueItem.findUniqueOrThrow({ where });
      return { item: await itemById(userId, raced.id), created: false };
    }
    throw error;
  }
}

/** Adds the newest unread articles (optionally with a tag) that are not queued yet, at the end. */
export async function addUnreadToQueue(userId: string, options: { tag?: string; limit?: number } = {}): Promise<number> {
  const limit = Math.max(1, Math.min(maximumBulk, options.limit ?? 20));
  const entries = await db.entry.findMany({
    where: {
      userId,
      archived: false,
      queueItems: { none: { userId } },
      ...(options.tag ? { tags: { some: { OR: [{ slug: options.tag }, { label: options.tag }] } } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true },
  });
  let position = (await edge(userId, "last")) ?? 0;
  const result = await db.listenQueueItem.createMany({
    data: entries.map((entry) => ({ userId, entryId: entry.id, position: (position += positionGap) })),
  });
  return result.count;
}

/** Moves an item to a 0-based index in the queue. */
export async function moveQueueItem(userId: string, id: string, index: number): Promise<void> {
  const rows = await db.listenQueueItem.findMany({ where: { userId }, orderBy: [{ position: "asc" }, { addedAt: "asc" }], select: { id: true, position: true } });
  const from = rows.findIndex((row) => row.id === id);
  if (from < 0) throw new QueueError("not_found", "Queue item not found");
  const others = rows.filter((row) => row.id !== id);
  const target = Math.max(0, Math.min(index, others.length));
  const before = others[target - 1]?.position;
  const after = others[target]?.position;
  let position: number | null;
  if (before === undefined && after === undefined) position = 0;
  else if (before === undefined) position = after! - positionGap;
  else if (after === undefined) position = before + positionGap;
  else position = after - before >= 2 ? Math.floor((before + after) / 2) : null;

  if (position !== null) {
    await db.listenQueueItem.update({ where: { id }, data: { position } });
    return;
  }
  // No room between the neighbours: renumber the whole queue with fresh gaps.
  const order = [...others.slice(0, target), rows[from]!, ...others.slice(target)];
  await db.$transaction(order.map((row, place) => db.listenQueueItem.update({ where: { id: row.id }, data: { position: (place + 1) * positionGap } })));
}

export async function removeQueueItem(userId: string, id: string): Promise<boolean> {
  const { count } = await db.listenQueueItem.deleteMany({ where: { id, userId } });
  return count > 0;
}

export async function clearQueue(userId: string): Promise<void> {
  await db.listenQueueItem.deleteMany({ where: { userId } });
}
