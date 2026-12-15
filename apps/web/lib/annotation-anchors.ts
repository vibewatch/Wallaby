import { JSDOM } from "jsdom";

import { readableBlocks, rangeForTextOffsets } from "@/lib/ai/blocks";
import type { Anchor, RangeSelector } from "@/lib/quote-locator";

export { locateQuote, sameQuote, type Anchor, type RangeSelector } from "@/lib/quote-locator";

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
