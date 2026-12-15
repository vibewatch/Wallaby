import { randomBytes } from "node:crypto";

import { z } from "zod";

import { deleteEntriesWithMedia } from "@/lib/article-images";
import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiRoute, invalidRequest, notFound, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { connectTags, parseTags } from "@/lib/entries";
import { entryApiSelect, serializeEntry } from "@/lib/entry-serializer";
import { highlightedContent } from "@/lib/highlighted-content";

type RouteContext = { params: Promise<{ id: string }> };

async function handleGET(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const query = new URL(request.url).searchParams;
  const content = query.get("include") === "content";
  if (!content) {
    const entry = await db.entry.findFirst({ where: { id, userId }, select: entryApiSelect });
    return entry ? Response.json(serializeEntry(entry)) : notFound("Entry");
  }
  // `highlights=1` marks the reader's highlights and numbers the paragraphs, for app readers without JavaScript.
  const highlights = query.get("highlights") === "1";
  const entry = await db.entry.findFirst({
    where: { id, userId },
    select: { ...entryApiSelect, content: true, ...(highlights ? { annotations: { select: { id: true, color: true, anchors: true, ranges: true }, orderBy: { createdAt: "asc" } } } : {}) },
  });
  if (!entry) return notFound("Entry");
  const html = highlights && "annotations" in entry ? highlightedContent(entry.content, entry.annotations) : entry.content;
  return Response.json(serializeEntry({ ...entry, content: html }, { content }));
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

async function handlePATCH(request: Request, context: RouteContext) {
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

async function handleDELETE(request: Request, context: RouteContext) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const { id } = await context.params;
  const deleted = await deleteEntriesWithMedia(userId, { id });
  return deleted ? new Response(null, { status: 204 }) : notFound("Entry");
}

export const GET = apiRoute(handleGET);
export const PATCH = apiRoute(handlePATCH);
export const DELETE = apiRoute(handleDELETE);
