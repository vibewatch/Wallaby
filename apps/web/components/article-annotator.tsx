"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";

import { readableBlocks } from "@/lib/ai/blocks";
import type { Anchor, RangeSelector } from "@/lib/quote-locator";
import { highlightRanges, selectorFromRange } from "@/lib/range-selectors";

type HighlightAnnotation = { id: string; quote: string; color: string; ranges: RangeSelector[]; anchors: Anchor[]; detached: boolean };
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
  /** Whether the article in the page carries marks drawn here, which must go before drawing again. */
  const drawn = useRef(false);
  // Every server render of the page (starring, tagging, archiving) passes a new array; the article is
  // parsed and its marks drawn again only when the highlights themselves changed.
  const signature = JSON.stringify(annotations);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the same highlights by value
  const highlighted = useMemo(() => annotations, [signature]);

  useEffect(() => {
    const annotations = highlighted;
    const root = rootRef.current;
    if (!root) return;
    // The server's markup is the article as is: it is only parsed and laid out again to clear old marks.
    if (drawn.current) root.innerHTML = html;
    drawn.current = annotations.length > 0;
    const blocks = readableBlocks(root);
    // Anchors are the server's location in the readable paragraphs, shared with the apps; highlights
    // the server could not anchor keep the browser's own selector. Either is used only while it still covers
    // the quote, otherwise the quote is found in the text again; detached highlights are not drawn.
    const highlights = annotations.flatMap((annotation) => highlightRanges(document, root, blocks, annotation)
      .map((range, index) => ({ annotation, range, first: index === 0 })));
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
  }, [highlighted, html]);

  useEffect(() => {
    // Selections change on every step of a drag (and of keyboard selection): the selection is read
    // once it has settled, not on each step.
    let settle: ReturnType<typeof setTimeout> | undefined;
    function handleSelectionChange() {
      clearTimeout(settle);
      settle = setTimeout(() => {
        const root = rootRef.current;
        const pending = root ? pendingSelection(root) : null;
        if (pending) {
          setSelection(pending);
          setNote("");
          setError(null);
        }
      }, 200);
    }
    document.addEventListener("selectionchange", handleSelectionChange);
    rootRef.current?.setAttribute("data-annotator-ready", "true");
    return () => {
      clearTimeout(settle);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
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
  return {
    quote,
    prefix: context(root, range, "before"),
    suffix: context(root, range, "after"),
    range: selectorFromRange(root, range),
  };
}

/**
 * The [contextLength] characters (whitespace collapsed) just before or after [range] in [root].
 * Only the blocks next to the selection are read, a few more while they are too short, rather than
 * the whole article each time.
 */
function context(root: Node, range: Range, side: "before" | "after"): string {
  // The child of [root] holding the selection's edge, then its neighbours one by one, then all of it.
  let reach: Node = side === "before" ? range.startContainer : range.endContainer;
  while (reach !== root && reach.parentNode && reach.parentNode !== root) reach = reach.parentNode;
  const around = document.createRange();
  for (;;) {
    if (reach === root) around.selectNodeContents(root);
    if (side === "before") {
      if (reach !== root) around.setStart(reach, 0);
      around.setEnd(range.startContainer, range.startOffset);
    } else {
      if (reach !== root) around.setEndAfter(reach);
      around.setStart(range.endContainer, range.endOffset);
    }
    const text = around.toString().replace(/\s+/g, " ");
    if (text.length > contextLength || reach === root) return side === "before" ? text.slice(-contextLength) : text.slice(0, contextLength);
    reach = (side === "before" ? reach.previousSibling : reach.nextSibling) ?? root;
  }
}
