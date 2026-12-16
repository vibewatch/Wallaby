import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import { escapeHtml } from "./html";
import { layoutPdfText, type PdfBlock, type PdfPageText } from "./pdf-layout";

export type PdfLimits = {
  /** Documents with more pages are refused (default 500). */
  maxPages?: number;
  /** Reading stops after this long (default 60 s), so a crafted PDF can't keep the server busy. */
  timeoutMs?: number;
};

export const DEFAULT_PDF_MAX_PAGES = 500;
export const DEFAULT_PDF_TIMEOUT_MS = 60_000;

export class PdfTimeoutError extends Error {
  constructor() {
    super("This PDF took too long to read");
    this.name = "PdfTimeoutError";
  }
}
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
  const deadline = Date.now() + (limits.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS);
  // PDF.js works in steps that yield to the event loop: each is raced against what is left of the time.
  const timely = async <T>(step: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const left = deadline - Date.now();
    if (left <= 0) {
      void step.catch(() => undefined);
      throw new PdfTimeoutError();
    }
    try {
      return await Promise.race([step, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PdfTimeoutError()), left); })]);
    } finally {
      clearTimeout(timer);
    }
  };
  let document: Awaited<typeof task.promise>;
  try {
    document = await timely(task.promise);
  } catch (error) {
    await task.destroy();
    throw error;
  }
  try {
    if (document.numPages > maxPages) throw new PdfTooLongError(document.numPages, maxPages);
    const metadata = await timely(document.getMetadata());
    const info = metadata.info as Record<string, unknown>;
    const pages: PdfPageText[] = [];
    let characters = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages && characters < MAX_TEXT_LENGTH; pageNumber += 1) {
      const page = await timely(document.getPage(pageNumber));
      const [, , width, height] = page.view;
      const content = await timely(page.getTextContent());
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
    await task.destroy();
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
