/**
 * The article blocks read aloud, in document order. The server splits saved HTML with this
 * selector for its sources and the reader finds the same elements in the rendered article, so a
 * paragraph index means the same block on both sides. Shared by server and browser code.
 */
export const readableBlockSelector = "h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, figcaption, dt, dd, td, th";

/** Blocks inside another readable block (a paragraph in a list item, say) are read as part of their outer block. */
export function readableBlocks(root: ParentNode): Element[] {
  const blocks: Element[] = [];
  for (const element of Array.from(root.querySelectorAll(readableBlockSelector))) {
    if (element.parentElement?.closest(readableBlockSelector) && root.contains(element.parentElement.closest(readableBlockSelector))) continue;
    if (blockText(element)) blocks.push(element);
  }
  return blocks;
}

export function blockText(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

/**
 * A DOM range for characters `start`–`end` of `blockText(element)`, mapping the collapsed,
 * trimmed text back onto the element's text nodes. Used to highlight the word being spoken.
 */
export function rangeForTextOffsets(element: Element, start: number, end: number): Range | null {
  if (end <= start) return null;
  const document = element.ownerDocument;
  const walker = document.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
  const positions: { node: Text; offset: number }[] = [];
  let pendingSpace: { node: Text; offset: number } | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const text = node.data;
    for (let offset = 0; offset < text.length; offset++) {
      if (/\s/.test(text[offset])) {
        if (positions.length && !pendingSpace) pendingSpace = { node, offset };
        continue;
      }
      if (pendingSpace) {
        positions.push(pendingSpace);
        pendingSpace = null;
      }
      positions.push({ node, offset });
    }
  }
  const first = positions[start];
  const last = positions[Math.min(end, positions.length) - 1];
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}
