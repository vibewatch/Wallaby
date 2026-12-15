import { auth } from "@/auth";
import { log } from "@/lib/log";
import { loadBinaryExportEntries } from "@/lib/binary-export-entries";
import { renderBinaryExport, type BinaryExportFormat } from "@/lib/binary-exports";
import { db } from "@/lib/db";
import { parseEntryFilters } from "@/lib/entry-filters";
import { entryOrderBy, parseEntrySort } from "@/lib/entry-sort";
import { exportContentType, streamExport, type TextExportFormat } from "@/lib/exports";
import { resolveEntryQuery } from "@/lib/search";

type Context = { params: Promise<{ format: string }> };

export async function GET(request: Request, { params }: Context) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: "Authentication required" }, { status: 401 });
  const { format } = await params;
  const textFormats: TextExportFormat[] = ["json", "csv", "xml", "txt", "md"];
  const binaryFormats: BinaryExportFormat[] = ["epub", "pdf"];
  if (![...textFormats, ...binaryFormats].includes(format as TextExportFormat | BinaryExportFormat)) return Response.json({ error: "Unsupported export format" }, { status: 404 });
  const query = new URL(request.url).searchParams;
  const scope = query.get("scope") ?? "all";
  if (!query.has("view")) query.set("view", scope);
  const filters = parseEntryFilters(query, "all");
  const [preference, sourceEntry] = await Promise.all([
    db.userPreference.findUnique({ where: { userId: session.user.id }, select: { readingSpeed: true } }),
    filters.view === "same-domain" && filters.sourceEntryId
      ? db.entry.findFirst({ where: { id: filters.sourceEntryId, userId: session.user.id }, select: { domainName: true } })
      : null,
  ]);
  const { where } = await resolveEntryQuery(session.user.id, filters, {
    readingSpeed: preference?.readingSpeed,
    sameDomain: sourceEntry?.domainName,
    entryId: query.get("id"),
  });
  const orderBy = entryOrderBy(parseEntrySort(query.get("sort"), false));
  const headers = (contentType: string) => ({
    "content-type": contentType,
    "content-disposition": `attachment; filename="wallaby-${filters.view}-${new Date().toISOString().slice(0, 10)}.${format}"`,
    "x-content-type-options": "nosniff",
  });
  if (binaryFormats.includes(format as BinaryExportFormat)) {
    // Archives are assembled whole; their formats cannot be emitted incrementally, so they are
    // limited in entries and bytes (lib/binary-export-entries.ts). The text formats stream below.
    const selection = await loadBinaryExportEntries(where, orderBy, format as BinaryExportFormat);
    // Plain text: the export is a download link, so the browser shows this body as the page.
    if (!selection.ok) {
      log("info", "export.too_large", { format });
      return new Response(selection.message, { status: 413, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
    }
    const output = await renderBinaryExport(selection.entries, format as BinaryExportFormat);
    return new Response(new Uint8Array(output.body).buffer, { headers: headers(output.contentType) });
  }
  // Order is fixed by one id query up front, so edits during a long download cannot skip or repeat entries.
  const ids = (await db.entry.findMany({ where, orderBy, select: { id: true } })).map(({ id }) => id);
  const textFormat = format as TextExportFormat;
  return new Response(streamExport(entryBatches(session.user.id, ids), textFormat), { headers: headers(exportContentType(textFormat)) });
}

async function* entryBatches(userId: string, ids: string[], size = 100) {
  for (let start = 0; start < ids.length; start += size) {
    const batch = ids.slice(start, start + size);
    const entries = await db.entry.findMany({ where: { userId, id: { in: batch } }, include: { tags: true, annotations: true } });
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    // An entry deleted mid-download is simply left out.
    yield batch.flatMap((id) => byId.get(id) ?? []);
  }
}
