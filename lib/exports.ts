import type { Annotation, Entry, Tag } from "@prisma/client";

import { serializeExportEntry } from "@/lib/entry-serializer";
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

const csvHeader = ["title", "url", "createdAt", "archived", "starred", "tags", "language", "readingTime"];

/**
 * A JSON export is a versioned Wallaby library file that the importer
 * recognizes. Its layout is cut from JSON.stringify(file, null, 2) itself, so
 * whole and streamed output match byte for byte.
 */
function jsonLayout(exportedAt: Date): ExportLayout {
  const empty = JSON.stringify({ format: "wallaby", version: 1, exportedAt: exportedAt.toISOString(), entries: [] }, null, 2);
  return {
    contentType: "application/json; charset=utf-8",
    open: `${empty.slice(0, -"[]\n}".length)}[\n`,
    // Serialized strings never contain raw line breaks, so indenting by line is exact.
    entry: (entry) => JSON.stringify(serializeExportEntry(entry), null, 2).replace(/^/gm, "    "),
    separator: ",\n",
    close: "\n  ]\n}",
    empty,
  };
}

const layouts: Record<Exclude<TextExportFormat, "json">, ExportLayout> = {
  csv: {
    contentType: "text/csv; charset=utf-8",
    open: csvHeader.join(","),
    entry: (entry) => `\r\n${[
      entry.title,
      entry.url,
      entry.createdAt.toISOString(),
      String(entry.archived),
      String(entry.starred),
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
    <createdAt>${entry.createdAt.toISOString()}</createdAt>
    <archived>${entry.archived}</archived>
    <starred>${entry.starred}</starred>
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

function layoutFor(format: TextExportFormat, exportedAt: Date): ExportLayout {
  return format === "json" ? jsonLayout(exportedAt) : layouts[format];
}

export function exportContentType(format: TextExportFormat): string {
  return layoutFor(format, new Date()).contentType;
}

export function renderExport(entries: ExportEntry[], format: TextExportFormat, exportedAt = new Date()): { body: string; contentType: string } {
  const layout = layoutFor(format, exportedAt);
  const body = !entries.length && layout.empty !== undefined
    ? layout.empty
    : `${layout.open}${entries.map(layout.entry).join(layout.separator)}${layout.close}`;
  return { body, contentType: layout.contentType };
}

/**
 * The same output as `renderExport`, written batch by batch so a large
 * library is never held in memory as entries or as one string.
 */
export function streamExport(batches: AsyncIterable<ExportEntry[]>, format: TextExportFormat, exportedAt = new Date()): ReadableStream<Uint8Array> {
  const layout = layoutFor(format, exportedAt);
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

/**
 * A CSV cell. Titles and tags come from the saved pages, and a spreadsheet runs a cell beginning with
 * =, +, -, @, a tab, or a carriage return as a formula; a leading apostrophe keeps it text (OWASP's
 * advice for CSV injection), which spreadsheets show without the apostrophe.
 */
function csv(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}
