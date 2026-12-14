/**
 * Rebuilds reading structure from the positioned text runs of a PDF text layer.
 *
 * A PDF has no paragraphs, only strings drawn at coordinates. These heuristics recover them:
 *
 * - Runs on one baseline join into a line; a wide horizontal gap (more than about one em)
 *   splits it, so the two halves of a two-column page stay separate.
 * - Running headers, footers, and page numbers are lines in the top or bottom tenth of a page
 *   whose text (digits ignored) repeats on many pages, or that are only a page number.
 * - Text clearly larger than the body size is a heading: the largest heading size is `h2`,
 *   smaller ones `h3`.
 * - A paragraph ends at a larger-than-usual line gap, an indented first line, or a short line
 *   ending a sentence. It continues across a page or column break unless the text before the
 *   break ended a sentence. Words hyphenated at a line end are joined.
 * - A page is read as two columns when many lines sit wholly left and wholly right of its
 *   centre: full-width lines (a title, an abstract) are read in place, and between them the
 *   left column is read before the right.
 *
 * Known limits: the column rule only knows two columns split near the middle of the page, so
 * three columns, uneven columns, or side notes are read row by row; tables and figure labels
 * come out as short paragraphs; headings set in bold at body size are not recognized; and
 * right-to-left or vertical text keeps the PDF's drawing order.
 */

export type PdfTextRun = { text: string; x: number; y: number; width: number; size: number };
export type PdfPageText = { number: number; width: number; height: number; runs: PdfTextRun[] };
export type PdfBlock = { kind: "h2" | "h3" | "p"; text: string; page: number };

type Line = { page: number; x0: number; x1: number; y: number; size: number; text: string; column: number };

const MARGIN_BAND = 0.1;

export function layoutPdfText(pages: PdfPageText[]): PdfBlock[] {
  const pageLines = pages.map((page) => ({ page, lines: pageLinesOf(page) }));
  const repeated = repeatedMarginLines(pageLines);
  const ordered = pageLines.flatMap(({ page, lines }) => readingOrder(page, lines.filter((line) => !isMarginNoise(page, line, repeated))));
  if (!ordered.length) return [];

  const bodySize = dominantSize(ordered);
  const headingSizes = [...new Set(ordered.filter((line) => isHeading(line, bodySize)).map((line) => roundSize(line.size)))].sort((a, b) => b - a);
  const lineGap = typicalLineGap(ordered, bodySize);
  const bounds = columnBounds(ordered, bodySize);

  const blocks: PdfBlock[] = [];
  let previous: Line | null = null;
  for (const line of ordered) {
    const heading = isHeading(line, bodySize);
    const kind = heading ? (roundSize(line.size) >= headingSizes[0] ? "h2" : "h3") : "p";
    const current = blocks.at(-1);
    if (current && previous && current.kind === kind && continues(previous, line, kind, lineGap, bounds)) {
      current.text = joinLines(current.text, line.text);
    } else {
      blocks.push({ kind, text: line.text, page: line.page });
    }
    previous = line;
  }
  return blocks.map((block) => ({ ...block, text: block.text.replace(/\s+/g, " ").trim() })).filter((block) => block.text);
}

/** Runs grouped by baseline, then split at gaps wide enough to be a column gutter. */
function pageLinesOf(page: PdfPageText): Line[] {
  const runs = page.runs
    .filter((run) => run.text.trim() && Number.isFinite(run.x) && Number.isFinite(run.y) && run.size > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfTextRun[][] = [];
  for (const run of runs) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y - run.y) <= Math.min(row[0].size, run.size) * 0.35) row.push(run);
    else rows.push([run]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let fragment: PdfTextRun[] = [];
    const flush = () => {
      if (fragment.length) lines.push(lineOf(page.number, fragment));
      fragment = [];
    };
    for (const run of row) {
      const last = fragment.at(-1);
      if (last && run.x - (last.x + last.width) > Math.max(last.size, run.size) * 1.2) flush();
      fragment.push(run);
    }
    flush();
  }
  return lines;
}

function lineOf(page: number, runs: PdfTextRun[]): Line {
  let text = "";
  let end = -Infinity;
  for (const run of runs) {
    const gap = run.x - end;
    if (text && gap > run.size * 0.12 && !/\s$/.test(text) && !/^\s/.test(run.text)) text += " ";
    text += run.text;
    end = Math.max(end, run.x + run.width);
  }
  const longest = runs.reduce((best, run) => (run.text.length > best.text.length ? run : best));
  return { page, x0: runs[0].x, x1: end, y: longest.y, size: longest.size, text: text.replace(/\s+/g, " ").trim(), column: 0 };
}

const pageNumberPattern = /^(?:[-–—]\s*)?(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:\/|of)\s*\d{1,4})?(?:\s*[-–—])?$/i;

function marginKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
}

function inMargin(page: PdfPageText, line: Line): boolean {
  return line.y >= page.height * (1 - MARGIN_BAND) || line.y <= page.height * MARGIN_BAND;
}

/** Margin lines whose text, digits aside, is on enough pages to be a running header or footer. */
function repeatedMarginLines(pageLines: { page: PdfPageText; lines: Line[] }[]): Set<string> {
  const pagesWith = new Map<string, number>();
  for (const { page, lines } of pageLines) {
    for (const key of new Set(lines.filter((line) => inMargin(page, line)).map((line) => marginKey(line.text)))) {
      pagesWith.set(key, (pagesWith.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(2, Math.ceil(pageLines.length * 0.4));
  return new Set([...pagesWith].filter(([, count]) => count >= threshold).map(([key]) => key));
}

function isMarginNoise(page: PdfPageText, line: Line, repeated: Set<string>): boolean {
  return inMargin(page, line) && (repeated.has(marginKey(line.text)) || pageNumberPattern.test(line.text));
}

/** Top to bottom; on a two-column page, each band of column text is read left column first. */
function readingOrder(page: PdfPageText, lines: Line[]): Line[] {
  const sorted = [...lines].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const gutter = page.width / 2;
  const tolerance = page.width * 0.02;
  const side = (line: Line) => (line.x1 <= gutter + tolerance ? 1 : line.x0 >= gutter - tolerance ? 2 : 0);
  const left = sorted.filter((line) => side(line) === 1).length;
  const right = sorted.filter((line) => side(line) === 2).length;
  if (left < 3 || right < 3 || right < sorted.length * 0.2) return sorted;

  const ordered: Line[] = [];
  let band: Line[] = [];
  const flush = () => {
    ordered.push(...band.filter((line) => line.column === 1), ...band.filter((line) => line.column === 2));
    band = [];
  };
  for (const line of sorted) {
    line.column = side(line);
    if (line.column === 0) {
      flush();
      ordered.push(line);
    } else band.push(line);
  }
  flush();
  return ordered;
}

function roundSize(size: number): number {
  return Math.round(size * 2) / 2;
}

/** The size most of the text is set in. */
function dominantSize(lines: Line[]): number {
  const weight = new Map<number, number>();
  for (const line of lines) weight.set(roundSize(line.size), (weight.get(roundSize(line.size)) ?? 0) + line.text.length);
  return [...weight].sort((a, b) => b[1] - a[1])[0][0];
}

function isHeading(line: Line, bodySize: number): boolean {
  return roundSize(line.size) >= bodySize * 1.15 && line.text.length <= 200 && /\p{L}/u.test(line.text);
}

/** The usual distance between consecutive body lines, so a wider one can mark a paragraph break. */
function typicalLineGap(lines: Line[], bodySize: number): number {
  const gaps: number[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const [previous, line] = [lines[index - 1], lines[index]];
    if (previous.page !== line.page || previous.column !== line.column || isHeading(line, bodySize) || isHeading(previous, bodySize)) continue;
    const gap = previous.y - line.y;
    if (gap > 0 && gap < line.size * 2.5) gaps.push(gap);
  }
  if (!gaps.length) return bodySize * 1.2;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

type Bounds = Map<string, { left: number; right: number }>;

function columnBounds(lines: Line[], bodySize: number): Bounds {
  const bounds: Bounds = new Map();
  for (const line of lines) {
    if (isHeading(line, bodySize)) continue;
    const key = `${line.page}:${line.column}`;
    const current = bounds.get(key);
    bounds.set(key, current ? { left: Math.min(current.left, line.x0), right: Math.max(current.right, line.x1) } : { left: line.x0, right: line.x1 });
  }
  return bounds;
}

const sentenceEnd = /[.!?:;。！？]["'”’)\]]*$/;

function continues(previous: Line, line: Line, kind: PdfBlock["kind"], lineGap: number, bounds: Bounds): boolean {
  const sameFlow = previous.page === line.page && previous.column === line.column;
  const gap = previous.y - line.y;
  if (kind !== "p") return sameFlow && gap > 0 && gap <= line.size * 1.6;

  const column = bounds.get(`${line.page}:${line.column}`);
  const indented = column ? line.x0 - column.left > line.size * 0.8 && line.x0 - previous.x0 > line.size * 0.8 : false;
  if (indented) return false;
  if (!sameFlow || gap <= 0) {
    // A page or column break: the paragraph carries on unless the text before it finished a sentence.
    return !sentenceEnd.test(previous.text) || /^\p{Ll}/u.test(line.text);
  }
  if (gap > lineGap * 1.4) return false;
  const previousColumn = bounds.get(`${previous.page}:${previous.column}`);
  const shortLine = previousColumn ? previous.x1 < previousColumn.right - previous.size * 3 : false;
  return !(shortLine && sentenceEnd.test(previous.text));
}

/** Joins a line to the text before it, mending a word hyphenated across the break. */
export function joinLines(before: string, after: string): string {
  const hyphenated = /(\p{L})[-\u00AD]$/u.exec(before);
  if (hyphenated && /^\p{Ll}/u.test(after)) return before.slice(0, -1) + after;
  if (before.endsWith("\u00AD")) return before.slice(0, -1) + after;
  return `${before} ${after}`;
}
