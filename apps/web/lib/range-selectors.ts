import { blockText, rangeForTextOffsets } from "@/lib/ai/blocks";
import { locateQuote, sameQuote, type Anchor, type RangeSelector } from "@/lib/quote-locator";

/**
 * The web reader's DOM selectors: a range as child-index paths from the article root plus offsets.
 * Shared by the browser annotator and the server's highlighted HTML, so both resolve a saved
 * selector the same way. The document is a parameter because the server works on a jsdom one.
 */

/** The selector for `range`, whose ends lie inside `root`. */
export function selectorFromRange(root: Node, range: Range): RangeSelector {
  return {
    start: pathForNode(root, range.startContainer),
    startOffset: range.startOffset,
    end: pathForNode(root, range.endContainer),
    endOffset: range.endOffset,
  };
}

/**
 * The range a selector names under `root`, or null when a path no longer leads to a node, an offset
 * is past the end of its node, or the range would be empty.
 */
export function rangeFromSelector(document: Document, root: Node, selector: RangeSelector): Range | null {
  const start = nodeAtPath(root, selector.start);
  const end = nodeAtPath(root, selector.end);
  if (!start || !end || selector.startOffset > nodeLength(start) || selector.endOffset > nodeLength(end)) return null;
  try {
    const range = document.createRange();
    range.setStart(start, selector.startOffset);
    range.setEnd(end, selector.endOffset);
    return range.collapsed ? null : range;
  } catch {
    return null;
  }
}

/** Saved selectors from a stored JSON value, skipping any that are malformed. */
export function rangeSelectors(value: unknown): RangeSelector[] {
  if (!Array.isArray(value)) return [];
  return value.filter((selector): selector is RangeSelector => Boolean(selector) && typeof selector === "object"
    && typeof selector.start === "string" && typeof selector.end === "string" && Number.isInteger(selector.startOffset) && Number.isInteger(selector.endOffset));
}

/** What drawing a highlight needs: its quote and where it was last found. */
export type DrawableHighlight = { quote: string; anchors: Anchor[]; ranges: RangeSelector[]; detached?: boolean };

/**
 * The DOM ranges to draw a highlight over in `root`, whose readable blocks are `blocks`. The stored
 * anchors win, then the browser's selectors, but only while the text they cover still reads as the
 * quote: offsets left over from an older copy of the article would otherwise paint the wrong words,
 * so the quote is then found in the text again. A detached highlight, whose quote is gone from the
 * article, is not drawn.
 */
export function highlightRanges(document: Document, root: Node, blocks: Element[], highlight: DrawableHighlight): Range[] {
  if (highlight.detached) return [];
  const quote = highlight.quote.trim();
  const fits = (ranges: Range[]) => ranges.length > 0 && (!quote || sameQuote(ranges.map((range) => range.toString()).join(""), quote));
  const fromAnchors = (anchors: Anchor[]) => anchors.flatMap(({ paragraph, start, end }) => {
    const block = blocks[paragraph];
    const range = block ? rangeForTextOffsets(block, start, end) : null;
    return range ? [range] : [];
  });
  const anchored = fromAnchors(highlight.anchors);
  if (fits(anchored)) return anchored;
  const selected = highlight.ranges.flatMap((selector) => {
    const range = rangeFromSelector(document, root, selector);
    return range ? [range] : [];
  });
  if (fits(selected)) return selected;
  if (!quote) return anchored.length ? anchored : selected;
  const located = locateQuote(blocks.map(blockText), quote);
  return located ? fromAnchors(located) : [];
}

function pathForNode(root: Node, node: Node): string {
  const indexes: number[] = [];
  let current: Node | null = node;
  while (current && current !== root) {
    const parent: Node | null = current.parentNode;
    if (!parent) break;
    indexes.push(Array.prototype.indexOf.call(parent.childNodes, current) as number);
    current = parent;
  }
  return indexes.reverse().join("/");
}

function nodeAtPath(root: Node, path: string): Node | null {
  let node: Node = root;
  if (!path) return node;
  for (const part of path.split("/")) {
    const child = /^\d+$/.test(part) ? node.childNodes[Number(part)] : undefined;
    if (!child) return null;
    node = child;
  }
  return node;
}

function nodeLength(node: Node): number {
  return node.nodeType === 3 /* Node.TEXT_NODE */ ? node.textContent?.length ?? 0 : node.childNodes.length;
}
