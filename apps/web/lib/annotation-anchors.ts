import { JSDOM } from "jsdom";

import { readableBlocks, rangeForTextOffsets } from "@/lib/ai/blocks";

/**
 * Where a highlight sits in the article: characters `start`–`end` (UTF-16 offsets) of readable
 * paragraph `paragraph`, the same split the reader reads aloud (`articleParagraphs`). A quote that
 * spans paragraphs has one anchor per paragraph. Apps without JavaScript draw `<mark>`s from these.
 */
export type Anchor = { paragraph: number; start: number; end: number };

/** The DOM selector the web reader records: child-index paths from the article root and offsets. */
export type RangeSelector = { start: string; startOffset: number; end: string; endOffset: number };

/** How much context before and after a quote is compared to tell repeated quotes apart. */
export const quoteContextLength = 32;

/** Characters that never take part in matching: whitespace, soft hyphens, and zero-width marks. */
const ignorable = /[\s­​-‍⁠﻿]/;

/** Typographic variants a copied quote may not share with the article, folded one-for-one. */
const folds: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "′": "'",
  "“": "\"", "”": "\"", "„": "\"", "″": "\"",
  "–": "-", "—": "-", "−": "-",
};

function compact(text: string): string {
  let result = "";
  for (const character of text) {
    if (!ignorable.test(character)) result += folds[character] ?? character;
  }
  return result;
}

/**
 * Finds `quote` in the paragraphs, ignoring differences in whitespace (line breaks, spaces between
 * paragraphs, non-breaking spaces) and typographic quotes and dashes. When the quote occurs more
 * than once, the occurrence whose surroundings best match `prefix` and `suffix` (each compared up to
 * 32 characters) wins; ties go to the earliest. Returns null when the quote is not in the text.
 */
export function locateQuote(paragraphs: string[], quote: string, { prefix = "", suffix = "" }: { prefix?: string; suffix?: string } = {}): Anchor[] | null {
  const needle = compact(quote);
  if (!needle) return null;
  let haystack = "";
  const positions: { paragraph: number; offset: number }[] = [];
  paragraphs.forEach((text, paragraph) => {
    for (let offset = 0; offset < text.length; offset++) {
      const character = text[offset]!;
      if (ignorable.test(character)) continue;
      haystack += folds[character] ?? character;
      positions.push({ paragraph, offset });
    }
  });

  const before = compact(prefix).slice(-quoteContextLength);
  const after = compact(suffix).slice(0, quoteContextLength);
  let best = -1;
  let bestScore = -1;
  for (let index = haystack.indexOf(needle); index >= 0; index = haystack.indexOf(needle, index + 1)) {
    const score = commonSuffix(haystack.slice(Math.max(0, index - before.length), index), before)
      + commonPrefix(haystack.slice(index + needle.length, index + needle.length + after.length), after);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  }
  if (best < 0) return null;

  const anchors: Anchor[] = [];
  for (let index = best; index < best + needle.length; index++) {
    const { paragraph, offset } = positions[index]!;
    const last = anchors.at(-1);
    if (last?.paragraph === paragraph) last.end = offset + 1;
    else anchors.push({ paragraph, start: offset, end: offset + 1 });
  }
  return anchors;
}

function commonSuffix(left: string, right: string): number {
  let count = 0;
  while (count < left.length && count < right.length && left[left.length - 1 - count] === right[right.length - 1 - count]) count++;
  return count;
}

function commonPrefix(left: string, right: string): number {
  let count = 0;
  while (count < left.length && count < right.length && left[count] === right[count]) count++;
  return count;
}

/**
 * The web reader's DOM selectors for anchors in saved HTML, so a highlight made from a quote is drawn
 * exactly like one made by selecting text in the browser. Anchors whose paragraph no longer exists
 * are skipped.
 */
export function selectorsForAnchors(html: string, anchors: Anchor[]): RangeSelector[] {
  const dom = new JSDOM(`<body>${html}</body>`);
  try {
    const body = dom.window.document.body;
    const blocks = readableBlocks(body);
    return anchors.flatMap(({ paragraph, start, end }) => {
      const block = blocks[paragraph];
      const range = block ? rangeForTextOffsets(block, start, end) : null;
      return range ? [{ start: pathFrom(body, range.startContainer), startOffset: range.startOffset, end: pathFrom(body, range.endContainer), endOffset: range.endOffset }] : [];
    });
  } finally {
    dom.window.close();
  }
}

function pathFrom(root: Node, node: Node): string {
  const indexes: number[] = [];
  for (let current: Node | null = node; current && current !== root; current = current.parentNode) {
    const parent: Node | null = current.parentNode;
    if (!parent) break;
    indexes.push(Array.prototype.indexOf.call(parent.childNodes, current) as number);
  }
  return indexes.reverse().join("/");
}

/** Anchors stored as JSON, keeping only well-formed ones. */
export function parseAnchors(value: unknown): Anchor[] {
  if (!Array.isArray(value)) return [];
  return value.filter((anchor): anchor is Anchor => {
    if (!anchor || typeof anchor !== "object") return false;
    const { paragraph, start, end } = anchor as Record<string, unknown>;
    return Number.isInteger(paragraph) && Number.isInteger(start) && Number.isInteger(end) && (paragraph as number) >= 0 && (start as number) >= 0 && (end as number) > (start as number);
  }).map(({ paragraph, start, end }) => ({ paragraph, start, end }));
}
