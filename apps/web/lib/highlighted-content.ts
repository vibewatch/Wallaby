import { JSDOM } from "jsdom";

import { readableBlocks } from "@/lib/ai/blocks";
import { parseAnchors } from "@/lib/annotation-anchors";
import { highlightRanges, rangeSelectors } from "@/lib/range-selectors";

type Highlight = { id: string; color: string; quote: string; detached: boolean; anchors: unknown; ranges: unknown };

/**
 * Saved HTML with each highlight wrapped in `<mark class="wallaby-highlight" data-annotation-id>`
 * and each readable block numbered with `data-paragraph` (the `articleParagraphs` index), for app
 * readers that run no JavaScript. A highlight that crosses elements becomes one mark per text
 * run, so the markup stays well formed. Only marks and attributes are added; the sanitizer that
 * cleaned the article keeps both. Highlights are placed by `highlightRanges`: stored offsets that no
 * longer cover the quote are not trusted, and detached highlights are left out.
 */
export function highlightedContent(html: string, highlights: Highlight[]): string {
  const dom = new JSDOM(`<body>${html}</body>`);
  try {
    const { document } = dom.window;
    const body = document.body;
    const blocks = readableBlocks(body);
    const located = highlights.flatMap((highlight) => highlightRanges(document, body, blocks, {
      quote: highlight.quote,
      anchors: parseAnchors(highlight.anchors),
      ranges: rangeSelectors(highlight.ranges),
      detached: highlight.detached,
    }).map((range) => ({ highlight, range })));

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
