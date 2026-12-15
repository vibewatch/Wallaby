import { z } from "zod";

import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute, invalidRequest, jsonBodyLimits, readJson } from "@/lib/api";
import { db } from "@/lib/db";
import { createEntryWithResult, hashUrl, mergeIntoExistingEntry, PageUnavailableError, parseTags } from "@/lib/entries";
import { articleParagraphs } from "@/lib/ai/sources";
import { entryApiSelect, serializeAnnotation, serializeEntry } from "@/lib/entry-serializer";
import { parseEntryFilters } from "@/lib/entry-filters";
import { entryOrderBy, parseEntrySort } from "@/lib/entry-sort";
import { InvalidEntryUrlError, parseEntryUrl } from "@wallaby/shared";
import { pageNumber, positiveInteger } from "@/lib/pagination";
import { PdfUploadError, pdfUploadLimits, savePdfUpload } from "@/lib/pdf-upload";
import { highlightedContent } from "@/lib/highlighted-content";
import { findEntryPage, resolveEntryQuery } from "@/lib/search";
import { readBodyWithLimit } from "@/lib/request-body";
import { recordUsageEvent } from "@/lib/usage";

/**
 * Lists entries with the library's own filters: `view`, `q`, `tag`, `sort`,
 * the advanced filters, `page`, and `perPage` (at most 100). `url` instead
 * looks up whether one address is saved, and `ids` (comma-separated, at most
 * 100) loads those entries in that order, skipping unknown ones: how the apps
 * keep many articles offline in one request. `include=content` adds article
 * HTML and its `contentVersion`, and with it `highlights=1` marks the reader's
 * highlights as the single entry does. With `ids`, `include` may also name
 * `paragraphs` and `annotations` (comma-separated), so an app keeping articles
 * offline needs one request rather than three per article; and `known`
 * (`<id>:<contentVersion>`, comma-separated) leaves out the content and
 * paragraphs of articles whose text the app already has as it is.
 */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const params = new URL(request.url).searchParams;
  const include = new Set((params.get("include") ?? "").split(",").map((part) => part.trim()));
  const content = include.has("content");
  const highlights = content && params.get("highlights") === "1";

  const lookup = params.get("url");
  if (lookup !== null) {
    let normalized: string;
    try { normalized = parseEntryUrl(lookup).toString(); }
    catch (error) {
      if (error instanceof InvalidEntryUrlError) return apiError(400, "invalid_url", error.message);
      throw error;
    }
    const match = await db.entry.findFirst({ where: { userId, OR: [{ urlHash: hashUrl(normalized) }, { url: normalized }] }, select: { id: true } });
    const items = match ? await loadEntries(userId, [match.id], content, highlights) : [];
    return Response.json({ items, page: 1, perPage: 1, total: items.length });
  }

  const ids = params.get("ids");
  if (ids !== null) {
    const wanted = [...new Set(ids.split(",").map((id) => id.trim()).filter(Boolean))];
    // Each entry with its content is parsed on the server (highlights, paragraphs), so fewer come at once.
    const most = content ? 20 : 100;
    if (wanted.length > most) return apiError(400, "too_many_ids", `Ask for at most ${most} entries at a time.`);
    const known = new Map((params.get("known") ?? "").split(",").flatMap((pair) => {
      const at = pair.lastIndexOf(":");
      return at > 0 ? [[pair.slice(0, at).trim(), pair.slice(at + 1).trim()] as const] : [];
    }));
    const items = content
      ? await loadOfflineCopies(userId, wanted, { highlights, paragraphs: include.has("paragraphs"), annotations: include.has("annotations"), known })
      : await loadEntries(userId, wanted, false);
    return Response.json({ items, page: 1, perPage: wanted.length, total: items.length });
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
  // Continue reading lists the most recently read first, unless another order is asked for.
  const orderBy = filters.view === "reading" && !params.get("sort") ? [{ readingProgressAt: "desc" as const }, { id: "desc" as const }] : entryOrderBy(sort);
  const { entries, total } = await findEntryPage({ where, ranked: sort === "relevance" ? ranked : null, orderBy, page, pageSize: perPage });
  // The page query fixes membership and order; the API's fuller shape is loaded for exactly those ids.
  return Response.json({ items: await loadEntries(userId, entries.map(({ id }) => id), content), page, perPage, total });
}

/** Serialized entries in the order of `ids`; with `highlights`, their HTML marks the reader's highlights. */
async function loadEntries(userId: string, ids: string[], content: boolean, highlights = false) {
  const where = { userId, id: { in: ids } };
  if (!content) {
    const rows = await db.entry.findMany({ where, select: entryApiSelect });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [serializeEntry(row)] : [];
    });
  }
  const rows = await db.entry.findMany({
    where,
    select: { ...entryApiSelect, content: true, annotations: { select: { id: true, color: true, quote: true, detached: true, anchors: true, ranges: true }, orderBy: { createdAt: "asc" } } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const { annotations, ...entry } = row;
    return [serializeEntry({ ...entry, content: highlights ? highlightedContent(entry.content, annotations) : entry.content }, { content: true })];
  });
}

/**
 * Entries with their content, as the apps keep them offline: with `paragraphs` and `annotations`
 * as asked. An entry whose `contentVersion` is the one the app gave in `known` comes without its
 * content and paragraphs, which the app already has.
 */
async function loadOfflineCopies(userId: string, ids: string[], options: { highlights: boolean; paragraphs: boolean; annotations: boolean; known: Map<string, string> }) {
  const rows = await db.entry.findMany({
    where: { userId, id: { in: ids } },
    select: { ...entryApiSelect, content: true, annotations: { orderBy: { createdAt: "asc" } } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const { annotations, ...entry } = row;
    const item: Record<string, unknown> = serializeEntry({ ...entry, content: options.highlights ? highlightedContent(entry.content, annotations) : entry.content }, { content: true });
    const unchanged = options.known.get(id) === item.contentVersion;
    if (unchanged) delete item.content;
    else if (options.paragraphs) item.paragraphs = articleParagraphs(entry.content);
    if (options.annotations) item.annotations = annotations.map(serializeAnnotation);
    return [item];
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

/**
 * Saves a URL, or an uploaded PDF sent as `multipart/form-data`. Returns 201 for a new entry and
 * 200 when it was already saved, after merging any new tags.
 */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  if (isMultipart(request)) return uploadPdf(request, userId);
  const body = await readJson(request, jsonBodyLimits.entry);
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
      keepUnfetched: true,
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

function isMultipart(request: Request): boolean {
  return request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "multipart/form-data";
}

/** `file` is the PDF; `tags` is optional and comma-separated. */
async function uploadPdf(request: Request, userId: string): Promise<Response> {
  const { maxBytes } = pdfUploadLimits();
  // The form is read into memory, so an oversized upload is refused before that when its size is
  // declared, and otherwise as soon as more than the limit (plus room for the form's own fields) arrives.
  const limit = maxBytes + 64 * 1024;
  const tooLarge = () => apiError(413, "pdf_too_large", `This PDF is larger than the ${Math.floor(maxBytes / 1024 / 1024)} MB limit`);
  if (Number(request.headers.get("content-length") ?? 0) > limit) return tooLarge();
  let form: FormData;
  try {
    const body = await readBodyWithLimit(request.body, limit);
    if (!body) return tooLarge();
    form = await new Response(body, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData();
  } catch { return apiError(400, "invalid_request", "The upload could not be read as multipart/form-data"); }
  const file = form.get("file");
  if (!(file instanceof File)) return apiError(400, "invalid_request", "Attach the PDF as the form field \"file\"");
  const tags = form.get("tags");
  let result: Awaited<ReturnType<typeof savePdfUpload>>;
  try {
    result = await savePdfUpload(userId, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, tags: parseTags(typeof tags === "string" ? tags.slice(0, 6_000) : undefined) });
  } catch (error) {
    if (error instanceof PdfUploadError) return apiError(error.status, error.code, error.message);
    throw error;
  }
  const entry = await db.entry.findUniqueOrThrow({ where: { id: result.entryId }, select: entryApiSelect });
  return Response.json(serializeEntry(entry), { status: result.created ? 201 : 200 });
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
