import { PDFDocument, type PDFFont, type PDFPage, StandardFonts } from "pdf-lib";

/**
 * Small PDFs laid out like real documents, generated with pdf-lib so the tests need no binary
 * fixtures. Each paragraph is word-wrapped to its column and set the way a typesetter would:
 * indented first lines or extra space between paragraphs, headings in larger type.
 */

const PAGE = { width: 612, height: 792 };
const BODY = 10;
const LEADING = 13;

const WORDS = "the tide rises twice a day because the moon pulls the water of the oceans toward it while the earth turns beneath that bulge of water and sailors have long read these rhythms to plan their departures".split(" ");

/** Deterministic filler prose: `count` words starting at `seed`, ending with a full stop. */
export function prose(count: number, seed = 0): string {
  const words = Array.from({ length: count }, (_, index) => WORDS[(seed + index * 7) % WORDS.length]);
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return `${words.join(" ")}.`;
}

type Cursor = { page: PDFPage; y: number };

class Writer {
  pages: PDFPage[] = [];
  constructor(readonly pdf: PDFDocument, readonly font: PDFFont, readonly bold: PDFFont) {}

  newPage(): Cursor {
    const page = this.pdf.addPage([PAGE.width, PAGE.height]);
    this.pages.push(page);
    return { page, y: PAGE.height - 90 };
  }

  heading(cursor: Cursor, text: string, size: number, x = 72): void {
    cursor.y -= size * 0.6;
    cursor.page.drawText(text, { x, y: cursor.y, size, font: this.bold });
    cursor.y -= size * 1.4;
  }

  /** Wraps `text` into lines no wider than `width`, the first `indent` narrower. */
  wrap(text: string, width: number, indent: number): string[] {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      const available = width - (lines.length === 0 ? indent : 0);
      if (this.font.widthOfTextAtSize(candidate, BODY) > available && line) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) lines.push(line);
    return lines;
  }

  /**
   * Draws a paragraph at `x` within `width`, moving to `next()` when the column is full. Returns
   * the cursor after it.
   */
  paragraph(cursor: Cursor, text: string, options: { x: number; width: number; indent?: number; bottom?: number; next?: () => Cursor & { x?: number }; spaceAfter?: number }): Cursor & { x: number } {
    const indent = options.indent ?? 0;
    let x = options.x;
    let current: Cursor = cursor;
    for (const [index, line] of this.wrap(text, options.width, indent).entries()) {
      if (current.y < (options.bottom ?? 72)) {
        if (!options.next) throw new Error("The column is full");
        const moved = options.next();
        current = moved;
        x = moved.x ?? options.x;
      }
      current.page.drawText(line, { x: x + (index === 0 ? indent : 0), y: current.y, size: BODY, font: this.font });
      current.y -= LEADING;
    }
    current.y -= options.spaceAfter ?? 0;
    return { ...current, x };
  }
}

async function document(build: (writer: Writer) => void | Promise<void>, metadata: { title?: string } = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  if (metadata.title) pdf.setTitle(metadata.title);
  const writer = new Writer(pdf, await pdf.embedFont(StandardFonts.TimesRoman), await pdf.embedFont(StandardFonts.TimesRomanBold));
  await build(writer);
  return pdf.save();
}

/**
 * One column: a title, two sections, and five paragraphs (indented first lines, no extra
 * spacing), one with a word hyphenated at a line end and the last running onto page 2.
 */
export function singleColumnPdf(): Promise<Uint8Array> {
  return document((writer) => {
    let cursor = writer.newPage();
    const next = () => writer.newPage();
    writer.heading(cursor, "Reading the Tides", 20);
    writer.heading(cursor, "Why tides happen", 14);
    for (const seed of [1, 2]) cursor = writer.paragraph(cursor, prose(90, seed), { x: 72, width: 468, indent: 18, next });
    // A word split across two lines with a hyphen.
    cursor.page.drawText("Harbour pilots learned to read the water long before the sea-", { x: 90, y: cursor.y, size: BODY, font: writer.font });
    cursor.y -= LEADING;
    cursor.page.drawText("son charts were printed, and they still check them today.", { x: 72, y: cursor.y, size: BODY, font: writer.font });
    cursor.y -= LEADING;
    writer.heading(cursor, "Reading a chart", 14);
    cursor = writer.paragraph(cursor, prose(120, 3), { x: 72, width: 468, indent: 18, next });
    // Long enough to break onto page 2 mid-sentence.
    writer.paragraph(cursor, prose(700, 5), { x: 72, width: 468, indent: 18, next });
  }, { title: "Reading the Tides" });
}

/** Two columns under a full-width title: three paragraphs on the left and three on the right, separated by space. */
export function twoColumnPdf(): Promise<Uint8Array> {
  return document((writer) => {
    const cursor = writer.newPage();
    writer.heading(cursor, "Tidal Patterns in Small Harbours", 18, 120);
    const top = cursor.y - 10;
    let left: Cursor = { page: cursor.page, y: top };
    for (const seed of [11, 12, 13]) left = writer.paragraph(left, prose(55, seed), { x: 72, width: 220, spaceAfter: 8 });
    let right: Cursor = { page: cursor.page, y: top };
    for (const seed of [14, 15, 16]) right = writer.paragraph(right, prose(55, seed), { x: 320, width: 220, spaceAfter: 8 });
  });
}

/** Three pages with a running header, a footer with the page number, and two paragraphs each. */
export function headerFooterPdf(): Promise<Uint8Array> {
  return document((writer) => {
    for (let page = 1; page <= 3; page += 1) {
      let cursor = writer.newPage();
      cursor.page.drawText("Harbour Almanac · Spring Edition", { x: 72, y: PAGE.height - 40, size: 9, font: writer.font });
      cursor.page.drawText(`Page ${page} of 3`, { x: 280, y: 36, size: 9, font: writer.font });
      cursor = writer.paragraph(cursor, prose(70, page * 2), { x: 72, width: 468, spaceAfter: 9 });
      writer.paragraph(cursor, prose(70, page * 2 + 1), { x: 72, width: 468, spaceAfter: 9 });
    }
  });
}

/** A one-pixel PNG, standing in for a scanned page image. */
const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0));

/** Two pages that are pictures only, with no text layer. */
export function scannedPdf(): Promise<Uint8Array> {
  return document(async (writer) => {
    const image = await writer.pdf.embedPng(PIXEL);
    for (let page = 0; page < 2; page += 1) writer.newPage().page.drawImage(image, { x: 0, y: 0, width: PAGE.width, height: PAGE.height });
  });
}
