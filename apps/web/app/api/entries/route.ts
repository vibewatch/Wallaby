import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, invalidRequest, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { createEntryWithResult, hashUrl, mergeIntoExistingEntry, PageUnavailableError, parseTags } from "@/lib/entries";
import { entryApiSelect, serializeEntry } from "@/lib/entry-serializer";
import { parseEntryFilters } from "@/lib/entry-filters";
import { entryOrderBy, parseEntrySort } from "@/lib/entry-sort";
import { InvalidEntryUrlError, parseEntryUrl } from "@wallaby/shared";
import { pageNumber, positiveInteger } from "@/lib/pagination";
import { findEntryPage, resolveEntryQuery } from "@/lib/search";
import { recordUsageEvent } from "@/lib/usage";

/**
 * Lists entries with the library's own filters: `view`, `q`, `tag`, `sort`,
 * the advanced filters, `page`, and `perPage` (at most 100). `url` instead
 * looks up whether one address is saved. `include=content` adds article HTML.
 */
export async function GET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const params = new URL(request.url).searchParams;
  const content = params.get("include") === "content";

  const lookup = params.get("url");
  if (lookup !== null) {
    let normalized: string;
    try { normalized = parseEntryUrl(lookup).toString(); }
    catch (error) {
      if (error instanceof InvalidEntryUrlError) return apiError(400, "invalid_url", error.message);
      throw error;
    }
    const match = await db.entry.findFirst({ where: { userId, OR: [{ urlHash: hashUrl(normalized) }, { url: normalized }] }, select: { id: true } });
    const items = match ? await loadEntries(userId, [match.id], content) : [];
    return Response.json({ items, page: 1, perPage: 1, total: items.length });
  }

  const filters = parseEntryFilters(params, "all");
  const perPage = Math.min(100, positiveInteger(params.get("perPage"), 30));
  const page = pageNumber(params.get("page"), perPage);
  const preference = await db.userPreference.findUnique({ where: { userId }, select: { readingSpeed: true } });
  const sameDomain = filters.view === "same-domain" && filters.sourceEntryId
    ? (await db.entry.findFirst({ where: { id: filters.sourceEntryId, userId }, select: { domainName: true } }))?.domainName
    : null;
  const { where, ranked } = await resolveEntryQuery(userId, filters, { readingSpeed: preference?.readingSpeed, sameDomain });
  const sort = parseEntrySort(params.get("sort"), Boolean(filters.query));
  const { entries, total } = await findEntryPage({ where, ranked: sort === "relevance" ? ranked : null, orderBy: entryOrderBy(sort), page, pageSize: perPage });
  // The page query fixes membership and order; the API's fuller shape is loaded for exactly those ids.
  return Response.json({ items: await loadEntries(userId, entries.map(({ id }) => id), content), page, perPage, total });
}

/** Serialized entries in the order of `ids`. */
async function loadEntries(userId: string, ids: string[], content: boolean) {
  const where = { userId, id: { in: ids } };
  const rows = content
    ? await db.entry.findMany({ where, select: { ...entryApiSelect, content: true } })
    : await db.entry.findMany({ where, select: entryApiSelect });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [serializeEntry(row, { content })] : [];
  });
}

const createEntry = z.object({
  url: z.string().min(1).max(2_000),
  title: z.string().trim().max(1_000).optional(),
  content: z.string().max(10_000_000).optional(),
  tags: z.union([z.array(z.string().max(120)).max(50), z.string().max(6_000)]).optional(),
  archived: z.boolean().optional(),
  starred: z.boolean().optional(),
}).strict();

/** Saves a URL. Returns 201 for a new entry and 200 when it was already saved, after merging any new tags. */
export async function POST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = createEntry.safeParse(body.value);
  if (!parsed.success) return invalidRequest(parsed.error);

  let result: Awaited<ReturnType<typeof createEntryWithResult>>;
  try {
    result = await createEntryWithResult(userId, {
      url: parsed.data.url,
      title: parsed.data.title,
      content: parsed.data.content,
      tags: parseTags(parsed.data.tags),
      archived: parsed.data.archived,
      starred: parsed.data.starred,
    });
  } catch (error) {
    if (error instanceof InvalidEntryUrlError) return apiError(400, "invalid_url", error.message);
    if (error instanceof PageUnavailableError) return apiError(422, "page_unavailable", error.message, { status: error.status });
    throw error;
  }
  if (!result.created) {
    await mergeIntoExistingEntry(userId, result.entry.id, { tags: parseTags(parsed.data.tags), archived: parsed.data.archived, starred: parsed.data.starred, content: parsed.data.content });
  }
  if (result.created) await recordUsageEvent(userId, "saved", { entryId: result.entry.id });
  const entry = await db.entry.findUniqueOrThrow({ where: { id: result.entry.id }, select: entryApiSelect });
  return Response.json(serializeEntry(entry), { status: result.created ? 201 : 200 });
}
