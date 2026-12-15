import { authenticateApiRequest, unauthorized } from "@/lib/api-auth";
import { apiError, apiRoute } from "@/lib/api";
import { db } from "@/lib/db";
import { buildOpml, parseOpml } from "@/lib/feeds/parse";
import { FeedNotFoundError, importOpmlSubscriptions, serializeFeed } from "@/lib/feeds/subscriptions";
import { readRequestWithLimit } from "@/lib/request-body";
import { parseTags } from "@/lib/text";

const MAXIMUM_OPML_BYTES = 2 * 1024 * 1024;

/** Every subscription as an OPML 2.0 file, for other feed readers. */
async function handleGET(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const subscriptions = await db.feedSubscription.findMany({ where: { userId }, orderBy: [{ title: "asc" }, { createdAt: "asc" }] });
  return new Response(buildOpml("Wallaby subscriptions", subscriptions), {
    headers: { "content-type": "text/x-opml; charset=utf-8", "content-disposition": 'attachment; filename="wallaby-subscriptions.opml"' },
  });
}

/**
 * Subscribes to every feed in an OPML file, sent as the raw XML body or as the multipart field
 * `file` (with optional comma-separated `tags`). New feeds are checked by the worker shortly after,
 * each importing its latest items.
 */
async function handlePOST(request: Request) {
  const userId = await authenticateApiRequest(request);
  if (!userId) return unauthorized();
  const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
  const tooLarge = () => apiError(413, "opml_too_large", "OPML files are limited to 2 MB");
  let xml: string;
  let tags: string[] = [];
  if (type === "multipart/form-data") {
    // Room for the form's own fields beside the file. Read with a limit, so an undeclared
    // (chunked) body is refused as soon as it grows past it rather than parsed whole.
    const bytes = await readRequestWithLimit(request, MAXIMUM_OPML_BYTES + 64 * 1024);
    if (!bytes) return tooLarge();
    const form = await new Response(bytes, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return apiError(400, "invalid_request", "Attach the OPML file as the form field \"file\"");
    if (file.size > MAXIMUM_OPML_BYTES) return tooLarge();
    xml = await file.text();
    const tagValue = form?.get("tags");
    tags = parseTags(typeof tagValue === "string" ? tagValue.slice(0, 6_000) : undefined);
  } else if (["text/xml", "application/xml", "text/x-opml", "application/octet-stream"].includes(type)) {
    const bytes = await readRequestWithLimit(request, MAXIMUM_OPML_BYTES);
    if (!bytes) return tooLarge();
    xml = new TextDecoder().decode(bytes);
  } else {
    return apiError(415, "unsupported_media_type", "Send the OPML file as XML or as multipart/form-data");
  }
  const outlines = parseOpml(xml);
  if (!outlines) return apiError(422, "invalid_opml", "This is not an OPML file");
  try {
    const result = await importOpmlSubscriptions(userId, outlines, tags);
    const subscriptions = await db.feedSubscription.findMany({ where: { userId }, orderBy: [{ title: "asc" }, { createdAt: "asc" }] });
    return Response.json({ ...result, items: subscriptions.map(serializeFeed) });
  } catch (error) {
    if (error instanceof FeedNotFoundError) return apiError(422, "invalid_opml", error.message);
    throw error;
  }
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
