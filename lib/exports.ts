import type { Annotation, Entry, Tag } from "@prisma/client";

import { serializeEntry } from "@/lib/entry-serializer";
import { stripHtml } from "@/lib/text";

export type TextExportFormat = "json" | "csv" | "xml" | "txt" | "md";
export type ExportEntry = Entry & { tags: Tag[]; annotations: Annotation[] };

/**
 * Each format as an opening, one chunk per entry, the text between entries,
 * and a closing, so a library can be written either whole or as a stream.
 */
type ExportLayout = {
  contentType: string;
  open: string;
  entry: (entry: ExportEntry) => string;
  separator: string;
  close: string;
  /** The complete output for zero entries, when it is not simply open + close. */
  empty?: string;
};

const csvHeader = ["title", "url", "created_at", "is_archived", "is_starred", "tags", "language", "reading_time"];

const layouts: Record<TextExportFormat, ExportLayout> = {
  json: {
    contentType: "application/json; charset=utf-8",
    open: "[\n",
    // Matches JSON.stringify(entries, null, 2); serialized strings never contain raw line breaks.
    entry: (entry) => JSON.stringify(serializeEntry(entry), null, 2).replace(/^/gm, "  "),
    separator: ",\n",
    close: "\n]",
    empty: "[]",
  },
  csv: {
    contentType: "text/csv; charset=utf-8",
    open: csvHeader.join(","),
    entry: (entry) => `\r\n${[
      entry.title,
      entry.url,
      entry.createdAt.toISOString(),
      String(Number(entry.archived)),
      String(Number(entry.starred)),
      entry.tags.map(({ label }) => label).join(","),
      entry.language ?? "",
      String(entry.readingTime),
    ].map(csv).join(",")}`,
    separator: "",
    close: "",
  },
  xml: {
    contentType: "application/xml; charset=utf-8",
    open: '<?xml version="1.0" encoding="UTF-8"?>\n<wallaby>',
    entry: (entry) => `
  <entry id="${xml(entry.id)}">
    <title>${xml(entry.title)}</title>
    <url>${xml(entry.url)}</url>
    <created_at>${entry.createdAt.toISOString()}</created_at>
    <is_archived>${Number(entry.archived)}</is_archived>
    <is_starred>${Number(entry.starred)}</is_starred>
    <tags>${entry.tags.map((tag) => `<tag>${xml(tag.label)}</tag>`).join("")}</tags>
    <content><![CDATA[${entry.content.replace(/]]>/g, "]]]]><![CDATA[>")}]]></content>
  </entry>`,
    separator: "",
    close: "\n</wallaby>",
  },
  md: {
    contentType: "text/markdown; charset=utf-8",
    open: "",
    entry: renderMarkdown,
    separator: "\n\n---\n\n",
    close: "",
  },
  txt: {
    contentType: "text/plain; charset=utf-8",
    open: "",
    entry: (entry) => `${entry.title}\n${entry.url}\n\n${stripHtml(entry.content)}`,
    separator: "\n\n-----\n\n",
    close: "",
  },
};

export function exportContentType(format: TextExportFormat): string {
  return layouts[format].contentType;
}

export function renderExport(entries: ExportEntry[], format: TextExportFormat): { body: string; contentType: string } {
  const layout = layouts[format];
  const body = !entries.length && layout.empty !== undefined
    ? layout.empty
    : `${layout.open}${entries.map(layout.entry).join(layout.separator)}${layout.close}`;
  return { body, contentType: layout.contentType };
}

/**
 * The same output as `renderExport`, written batch by batch so a large
 * library is never held in memory as entries or as one string.
 */
export function streamExport(batches: AsyncIterable<ExportEntry[]>, format: TextExportFormat): ReadableStream<Uint8Array> {
  const layout = layouts[format];
  const encoder = new TextEncoder();
  const iterator = batches[Symbol.asyncIterator]();
  let written = 0;
  let finished = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      // Each pull must enqueue something, or a waiting reader is never served.
      while (true) {
        const { value: batch, done } = await iterator.next();
        if (done) {
          finished = true;
          controller.enqueue(encoder.encode(!written && layout.empty !== undefined ? layout.empty : `${written ? "" : layout.open}${layout.close}`));
          controller.close();
          return;
        }
        if (!batch.length) continue;
        const chunk = batch.map(layout.entry).join(layout.separator);
        controller.enqueue(encoder.encode(`${written ? layout.separator : layout.open}${chunk}`));
        written += batch.length;
        return;
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

function renderMarkdown(entry: ExportEntry): string {
  const tags = entry.tags.map(({ label }) => `#${label}`).join(" ");
  return `# ${entry.title}\n\nSource: ${entry.url}\nSaved: ${entry.createdAt.toISOString()}${tags ? `\nTags: ${tags}` : ""}\n\n${stripHtml(entry.content)}`;
}

function csv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}
