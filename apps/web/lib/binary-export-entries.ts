import type { Prisma } from "@prisma/client";

import type { BinaryExportEntry, BinaryExportFormat } from "@/lib/binary-exports";
import { db } from "@/lib/db";

/**
 * EPUB and PDF files are assembled whole in memory (neither format can be written as a stream),
 * so they are limited to what one request can safely hold. The text formats stream and have no
 * limit; a larger library can be exported as those, or in narrower EPUB/PDF scopes.
 */
export const binaryExportLimits = {
  entries: 500,
  /** Article HTML, annotation text, and (for EPUB) stored images, together. */
  bytes: 100 * 1024 * 1024,
};

export type BinaryExportSelection =
  | { ok: true; entries: BinaryExportEntry[] }
  | { ok: false; limit: "entries" | "bytes"; message: string };

const batchSize = 50;

/**
 * The entries [where] selects, in [orderBy] order, or which limit they exceed. Entries are
 * counted first, then loaded in batches whose sizes are added up as they arrive, so an
 * oversized export stops loading as soon as it passes the byte limit.
 */
export async function loadBinaryExportEntries(
  where: Prisma.EntryWhereInput,
  orderBy: Prisma.EntryOrderByWithRelationInput | Prisma.EntryOrderByWithRelationInput[],
  format: BinaryExportFormat,
  limits = binaryExportLimits,
): Promise<BinaryExportSelection> {
  const ids = (await db.entry.findMany({ where, orderBy, select: { id: true }, take: limits.entries + 1 })).map(({ id }) => id);
  if (ids.length > limits.entries) {
    return { ok: false, limit: "entries", message: `EPUB and PDF exports hold at most ${limits.entries} entries. Export a narrower selection (a tag, a search, or unread only), or use JSON, CSV, XML, Markdown, or text, which have no limit.` };
  }
  const entries: BinaryExportEntry[] = [];
  let bytes = 0;
  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    const loaded = await db.entry.findMany({ where: { ...where, id: { in: batch } }, include: { tags: true, annotations: true, images: format === "epub" } });
    const byId = new Map(loaded.map((entry) => [entry.id, entry]));
    for (const id of batch) {
      const entry = byId.get(id);
      if (!entry) continue;
      bytes += Buffer.byteLength(entry.content) + entry.annotations.reduce((sum, annotation) => sum + Buffer.byteLength(annotation.text) + Buffer.byteLength(annotation.quote), 0)
        + (entry.images ?? []).reduce((sum, image) => sum + image.byteSize, 0);
      if (bytes > limits.bytes) {
        return { ok: false, limit: "bytes", message: `This selection is larger than the ${Math.floor(limits.bytes / 1024 / 1024)} MB EPUB and PDF exports can hold. Export a narrower selection, or use JSON, CSV, XML, Markdown, or text, which have no limit.` };
      }
      entries.push(entry);
    }
  }
  return { ok: true, entries };
}
