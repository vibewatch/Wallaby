"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";

import { rangeForTextOffsets, readableBlocks } from "@/lib/ai/blocks";
import type { Anchor, RangeSelector } from "@/lib/annotation-anchors";

type HighlightAnnotation = { id: string; quote: string; color: string; ranges: RangeSelector[]; anchors: Anchor[] };
type PendingSelection = { quote: string; prefix: string; suffix: string; range: RangeSelector };

/** Context sent with a selection so the server can tell repeated quotes apart. */
const contextLength = 32;

export function ArticleAnnotator({ entryId, html, annotations }: { entryId: string; html: string; annotations: HighlightAnnotation[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const [selection, setSelection] = useState<PendingSelection | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.innerHTML = html;
    const blocks = readableBlocks(root);
    const highlights = annotations.flatMap((annotation) => {
      // Anchors are the server's location in the readable paragraphs, shared with the apps; older
      // highlights fall back to the browser's own selector, then to the first match of the quote.
      const anchored = annotation.anchors.flatMap(({ paragraph, start, end }) => {
        const block = blocks[paragraph];
        const range = block ? rangeForTextOffsets(block, start, end) : null;
        return range ? [range] : [];
      });
      const selector = annotation.ranges[0];
      const ranges = anchored.length ? anchored : [(selector ? rangeFromSelector(root, selector) : null) ?? quoteRange(root, annotation.quote)].filter((range): range is Range => range !== null);
      return ranges.map((range, index) => ({ annotation, range, first: index === 0 }));
    });
    highlights.sort((left, right) => right.range.compareBoundaryPoints(Range.START_TO_START, left.range));
    for (const { annotation, range, first } of highlights) {
      try {
        const mark = document.createElement("mark");
        mark.className = "annotation-highlight";
        mark.dataset.annotationId = annotation.id;
        mark.dataset.color = annotation.color;
        if (first) mark.id = `annotation-${annotation.id}`;
        mark.title = annotation.quote;
        mark.append(range.extractContents());
        range.insertNode(mark);
      } catch {
        // A stale selector should never make the article unreadable.
      }
    }
    // Exported notes link to `#annotation-<id>`; the marks only exist now, so scroll to them here.
    const target = window.location.hash.startsWith("#annotation-") ? document.getElementById(decodeURIComponent(window.location.hash.slice(1))) : null;
    target?.scrollIntoView({ block: "center" });
  }, [annotations, html]);

  useEffect(() => {
    function handleSelectionChange() {
      const root = rootRef.current;
      const pending = root ? pendingSelection(root) : null;
      if (pending) {
        setSelection(pending);
        setNote("");
        setError(null);
      }
    }
    document.addEventListener("selectionchange", handleSelectionChange);
    rootRef.current?.setAttribute("data-annotator-ready", "true");
    return () => document.removeEventListener("selectionchange", handleSelectionChange);
  }, []);

  function captureSelection() {
    const root = rootRef.current;
    const pending = root ? pendingSelection(root) : null;
    if (!pending) return;
    setSelection(pending);
    setNote("");
    setError(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || saving) return;
    setSaving(true);
    setError(null);
    const response = await fetch(`/api/entries/${entryId}/annotations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: note.trim(), quote: selection.quote, prefix: selection.prefix, suffix: selection.suffix, ranges: [selection.range] }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      setError(body?.error?.message ?? "The highlight could not be saved");
      setSaving(false);
      return;
    }
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setNote("");
    setSaving(false);
    router.refresh();
  }

  return (
    <>
      <div ref={rootRef} className="article-content" data-annotator-ready="false" onMouseUp={captureSelection} dangerouslySetInnerHTML={{ __html: html }} />
      {selection ? <aside className="selection-annotation" role="dialog" aria-label="New highlight">
        <form onSubmit={save}>
          <strong>Annotate selection</strong>
          <blockquote>{selection.quote}</blockquote>
          <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Why does this matter? (optional)" aria-label="Highlight note" rows={3} autoFocus />
          {error ? <p role="alert">{error}</p> : null}
          <div><button type="button" onClick={() => setSelection(null)}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save highlight"}</button></div>
        </form>
      </aside> : null}
    </>
  );
}

function pendingSelection(root: Node): PendingSelection | null {
  const browserSelection = window.getSelection();
  if (!browserSelection || browserSelection.rangeCount !== 1 || browserSelection.isCollapsed) return null;
  const range = browserSelection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const quote = browserSelection.toString().replace(/\s+/g, " ").trim().slice(0, 10_000);
  if (!quote) return null;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.selectNodeContents(root);
  after.setStart(range.endContainer, range.endOffset);
  return {
    quote,
    prefix: before.toString().replace(/\s+/g, " ").slice(-contextLength),
    suffix: after.toString().replace(/\s+/g, " ").slice(0, contextLength),
    range: selectorFromRange(root, range),
  };
}

function selectorFromRange(root: Node, range: Range): RangeSelector {
  return {
    start: pathForNode(root, range.startContainer),
    startOffset: range.startOffset,
    end: pathForNode(root, range.endContainer),
    endOffset: range.endOffset,
  };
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

function rangeFromSelector(root: Node, selector: RangeSelector): Range | null {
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

function nodeAtPath(root: Node, path: string): Node | null {
  let node: Node = root;
  if (!path) return node;
  for (const part of path.split("/")) {
    const index = Number(part);
    if (!Number.isInteger(index) || index < 0 || !node.childNodes[index]) return null;
    node = node.childNodes[index];
  }
  return node;
}

function nodeLength(node: Node): number {
  return node.nodeType === Node.TEXT_NODE ? node.textContent?.length ?? 0 : node.childNodes.length;
}

function quoteRange(root: Node, quote: string): Range | null {
  if (!quote) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const index = node.textContent?.indexOf(quote) ?? -1;
    if (index >= 0) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + quote.length);
      return range;
    }
    node = walker.nextNode();
  }
  return null;
}
