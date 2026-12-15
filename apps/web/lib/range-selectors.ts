import type { RangeSelector } from "@/lib/annotation-anchors";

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
