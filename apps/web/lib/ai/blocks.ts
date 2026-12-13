/**
 * The article blocks narration reads, in document order. The server splits saved HTML with this
 * selector and the reader finds the same elements in the rendered article, so a paragraph index
 * in a narration's timeline points at the element being read. Shared by server and browser code.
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
