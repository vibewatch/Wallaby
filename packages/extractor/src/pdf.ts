import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { layoutPdfText, type PdfBlock, type PdfPageText } from "./pdf-layout";

export type PdfLimits = {
  /** Documents with more pages are refused (default 500). */
  maxPages?: number;
};

export const DEFAULT_PDF_MAX_PAGES = 500;
const MAX_TEXT_LENGTH = 2_000_000;
/** Fewer readable characters per page than this means the pages are pictures of text. */
const SCANNED_CHARACTERS_PER_PAGE = 16;

export type ExtractedPdf = {
  title: string | null;
  authors: string[];
  date: string | null;
  html: string;
  summary: string;
  pages: number;
};

/** The PDF's pages are images, with (almost) no text layer to read. */
export class ScannedPdfError extends Error {
  constructor() {
    super("This PDF is a scan; text recognition isn't supported yet");
    this.name = "ScannedPdfError";
  }
}

export class PdfTooLongError extends Error {
  constructor(readonly pages: number, readonly maxPages: number) {
    super(`This PDF has ${pages} pages; Wallaby reads PDFs of up to ${maxPages} pages`);
    this.name = "PdfTooLongError";
  }
}

/**
 * Reads a PDF's text layer and rebuilds headings and paragraphs from it (see `pdf-layout.ts`).
 * Each block records the page it starts on as `data-page`, so a citation can name the page.
 */
export async function extractPdf(bytes: Uint8Array, limits: PdfLimits = {}): Promise<ExtractedPdf> {
  const maxPages = limits.maxPages ?? DEFAULT_PDF_MAX_PAGES;
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true, isEvalSupported: false });
  const document = await task.promise;
  try {
    if (document.numPages > maxPages) throw new PdfTooLongError(document.numPages, maxPages);
    const metadata = await document.getMetadata();
    const info = metadata.info as Record<string, unknown>;
    const pages: PdfPageText[] = [];
    let characters = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages && characters < MAX_TEXT_LENGTH; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const [, , width, height] = page.view;
      const content = await page.getTextContent();
      const runs = content.items.flatMap((item) => {
        if (!("str" in item) || !item.str) return [];
        const [a, b, c, d, x, y] = item.transform as number[];
        characters += item.str.replace(/\s/g, "").length;
        return [{ text: item.str, x: x - page.view[0], y: y - page.view[1], width: item.width, size: Math.hypot(c, d) || Math.hypot(a, b) || item.height }];
      });
      pages.push({ number: pageNumber, width: width - page.view[0], height: height - page.view[1], runs });
      page.cleanup();
    }
    if (characters < Math.max(1, document.numPages) * SCANNED_CHARACTERS_PER_PAGE) throw new ScannedPdfError();

    const blocks = layoutPdfText(pages);
    const title = stringMetadata(metadata.metadata?.get("dc:title")) ?? stringMetadata(info.Title) ?? blocks.find((block) => block.kind !== "p" && block.page === 1)?.text ?? null;
    const author = stringMetadata(metadata.metadata?.get("dc:creator")) ?? stringMetadata(info.Author);
    const date = pdfDate(stringMetadata(metadata.metadata?.get("xmp:createdate")) ?? stringMetadata(info.CreationDate));
    const firstParagraph = blocks.find((block) => block.kind === "p")?.text ?? "";
    return {
      title,
      authors: author ? author.split(/\s*[,;]\s*/).filter(Boolean).slice(0, 100) : [],
      date,
      html: renderBlocks(blocks),
      summary: firstParagraph.length > 250 ? `${firstParagraph.slice(0, 250).replace(/\s+\S*$/, "")} …` : firstParagraph,
      pages: document.numPages,
    };
  } finally {
    await document.destroy();
  }
}

function renderBlocks(blocks: PdfBlock[]): string {
  let length = 0;
  const parts: string[] = [];
  for (const block of blocks) {
    if (length > MAX_TEXT_LENGTH) break;
    length += block.text.length;
    parts.push(`<${block.kind} data-page="${block.page}">${escapeHtml(block.text)}</${block.kind}>`);
  }
  return parts.length ? `<article class="wallaby-pdf">${parts.join("")}</article>` : "";
}

function stringMetadata(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function pdfDate(value: string | null): string | null {
  if (!value) return null;
  if (!value.startsWith("D:")) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const match = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2] ?? 1) - 1, Number(match[3] ?? 1), Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0)));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character]!);
}
