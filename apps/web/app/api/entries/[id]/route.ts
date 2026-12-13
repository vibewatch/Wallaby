import { randomBytes } from "node:crypto";

import { z } from "zod";

import { deleteEntriesWithMedia } from "@/lib/article-images";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { invalidRequest, notFound, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { connectTags, parseTags } from "@/lib/entries";
import { entryApiSelect, serializeEntry } from "@/lib/entry-serializer";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const content = new URL(request.url).searchParams.get("include") === "content";
  const entry = content
    ? await db.entry.findFirst({ where: { id, userId }, select: { ...entryApiSelect, content: true } })
    : await db.entry.findFirst({ where: { id, userId }, select: entryApiSelect });
  return entry ? Response.json(serializeEntry(entry, { content })) : notFound("Entry");
}

const entryChanges = z.object({
  title: z.string().trim().min(1).max(1_000).optional(),
  /** Replaces the entry's tags; send [] to clear them. */
  tags: z.union([z.array(z.string().max(120)).max(50), z.string().max(6_000)]).optional(),
  archived: z.boolean().optional(),
  starred: z.boolean().optional(),
  /** Creates or revokes the public share link. */
  shared: z.boolean().optional(),
}).strict();

export async function PATCH(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = entryChanges.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);
  const current = await db.entry.findFirst({ where: { id, userId }, select: { archived: true, archivedAt: true, starred: true, starredAt: true, shareToken: true, sharedAt: true } });
  if (!current) return notFound("Entry");

  const { title, tags, archived, starred, shared } = parsed.data;
  const entry = await db.entry.update({
    where: { id },
    data: {
      title,
      ...(tags === undefined ? {} : { tags: { set: [], connectOrCreate: connectTags(userId, parseTags(tags)) } }),
      ...(archived === undefined ? {} : { archived, archivedAt: archived ? current.archivedAt ?? new Date() : null }),
      ...(starred === undefined ? {} : { starred, starredAt: starred ? current.starredAt ?? new Date() : null }),
      ...(shared === undefined ? {} : shared
        ? { shareToken: current.shareToken ?? randomBytes(24).toString("base64url"), sharedAt: current.sharedAt ?? new Date() }
        : { shareToken: null, sharedAt: null }),
    },
    select: entryApiSelect,
  });
  return Response.json(serializeEntry(entry));
}

export async function DELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const deleted = await deleteEntriesWithMedia(userId, { id });
  return deleted ? new Response(null, { status: 204 }) : notFound("Entry");
}
