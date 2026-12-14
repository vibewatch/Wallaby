import { JSDOM } from "jsdom";

import { readableBlocks, rangeForTextOffsets } from "@/lib/ai/blocks";
import { parseAnchors, type RangeSelector } from "@/lib/annotation-anchors";

type Highlight = { id: string; color: string; anchors: unknown; ranges: unknown };

/**
 * Saved HTML with each highlight wrapped in `<mark class="wallaby-highlight" data-annotation-id>`
 * and each readable block numbered with `data-paragraph` (the `articleParagraphs` index), for app
 * readers that run no JavaScript. A highlight that crosses elements becomes one mark per text
 * run, so the markup stays well formed. Only marks and attributes are added; the sanitizer that
 * cleaned the article keeps both.
 */
export function highlightedContent(html: string, highlights: Highlight[]): string {
  const dom = new JSDOM(`<body>${html}</body>`);
  try {
    const { document } = dom.window;
    const body = document.body;
    const blocks = readableBlocks(body);
    const located = highlights.flatMap((highlight) => {
      const anchored = parseAnchors(highlight.anchors).flatMap(({ paragraph, start, end }) => {
        const block = blocks[paragraph];
        const range = block ? rangeForTextOffsets(block, start, end) : null;
        return range ? [range] : [];
      });
      const ranges = anchored.length ? anchored : rangeSelectors(highlight.ranges).flatMap((selector) => {
        const range = rangeFromSelector(document, body, selector);
        return range ? [range] : [];
      });
      return ranges.map((range) => ({ highlight, range }));
    });

    // Every range is resolved before the document changes; text runs are then wrapped from the end
    // of each text node backwards, so earlier offsets in the same node stay valid.
    const runs = located.flatMap(({ highlight, range }) => textRuns(document, range).map((run) => ({ ...run, highlight })));
    const byNode = new Map<Text, typeof runs>();
    for (const run of runs) byNode.set(run.node, [...(byNode.get(run.node) ?? []), run]);
    for (const [node, nodeRuns] of byNode) {
      nodeRuns.sort((left, right) => right.start - left.start);
      // Overlapping highlights share the overlap's mark rather than nesting.
      let limit = node.length;
      for (const { start, end: runEnd, highlight } of nodeRuns) {
        const end = Math.min(runEnd, limit);
        if (start >= end || !node.data.slice(start, end).trim()) continue;
        limit = start;
        if (end < node.length) node.splitText(end);
        const text = start > 0 ? node.splitText(start) : node;
        const mark = document.createElement("mark");
        mark.className = "wallaby-highlight";
        mark.setAttribute("data-annotation-id", highlight.id);
        mark.setAttribute("data-color", highlight.color);
        text.replaceWith(mark);
        mark.append(text);
      }
    }
    blocks.forEach((block, index) => block.setAttribute("data-paragraph", String(index)));
    return body.innerHTML;
  } finally {
    dom.window.close();
  }
}

function textRuns(document: Document, range: Range): { node: Text; start: number; end: number }[] {
  const root = range.commonAncestorContainer;
  const nodes: Text[] = [];
  if (root.nodeType === 3) nodes.push(root as Text);
  else {
    const walker = document.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (range.intersectsNode(node)) nodes.push(node);
    }
  }
  return nodes.map((node) => ({
    node,
    start: node === range.startContainer ? range.startOffset : 0,
    end: node === range.endContainer ? range.endOffset : node.length,
  })).filter(({ start, end }) => end > start);
}

function rangeSelectors(value: unknown): RangeSelector[] {
  if (!Array.isArray(value)) return [];
  return value.filter((selector): selector is RangeSelector => Boolean(selector) && typeof selector === "object"
    && typeof selector.start === "string" && typeof selector.end === "string" && Number.isInteger(selector.startOffset) && Number.isInteger(selector.endOffset));
}

function rangeFromSelector(document: Document, root: Node, selector: RangeSelector): Range | null {
  const start = nodeAtPath(root, selector.start);
  const end = nodeAtPath(root, selector.end);
  if (!start || !end) return null;
  try {
    const range = document.createRange();
    range.setStart(start, selector.startOffset);
    range.setEnd(end, selector.endOffset);
    return range.collapsed ? null : range;
  } catch {
    return null;
  }
}

function nodeAtPath(root: Node, path: string): Node | null {
  let node: Node = root;
  if (!path) return node;
  for (const part of path.split("/")) {
    const child = node.childNodes[Number(part)];
    if (!/^\d+$/.test(part) || !child) return null;
    node = child;
  }
  return node;
}
