import type { Annotation, Prisma } from "@prisma/client";

import { articleParagraphs } from "@/lib/ai/sources";
import { locateQuote, parseAnchors, selectorsForAnchors, type Anchor } from "@/lib/annotation-anchors";
import type { AnnotationInput } from "@/lib/annotation-input";
import { db } from "@/lib/db";

export class QuoteNotFoundError extends Error {
  constructor() {
    super("The quote was not found in this article");
    this.name = "QuoteNotFoundError";
  }
}

/**
 * Saves a highlight. The quote is located in the article's readable paragraphs, which gives the
 * anchors apps draw from and the DOM ranges the web reader draws from. A quote that cannot be found is an error unless the client located it itself (`ranges`)
 * or `strict` is off (a typed note whose quote is free text).
 */
export async function createAnnotation(userId: string, entry: { id: string; content: string }, input: AnnotationInput, { strict = true }: { strict?: boolean } = {}): Promise<Annotation> {
  const quote = input.quote.trim();
  const anchors: Anchor[] = (quote ? locateQuote(articleParagraphs(entry.content), quote, input) : null) ?? [];
  if (quote && !anchors.length && strict && !input.ranges?.length) throw new QuoteNotFoundError();
  // Selectors computed from the saved HTML beat the browser's, which may count earlier highlight marks.
  const ranges = anchors.length ? selectorsForAnchors(entry.content, anchors) : input.ranges ?? [];
  return db.annotation.create({
    data: { userId, entryId: entry.id, text: input.text, quote: input.quote, color: input.color, ranges, anchors: anchors as Prisma.InputJsonValue },
  });
}

/** How much of the old text around a highlight is kept to tell repeated quotes apart in the new text. */
const contextLength = 32;

/** The text just before and after `anchors` in the paragraphs they were made against, joined by spaces. */
function quoteContext(paragraphs: string[], anchors: Anchor[]): { prefix: string; suffix: string } {
  const first = anchors[0];
  const last = anchors.at(-1);
  if (!first || !last || !paragraphs[first.paragraph] || !paragraphs[last.paragraph]) return { prefix: "", suffix: "" };
  const offsetOf = (paragraph: number) => paragraphs.slice(0, paragraph).reduce((total, text) => total + text.length + 1, 0);
  const joined = paragraphs.join(" ");
  const start = offsetOf(first.paragraph) + first.start;
  const end = offsetOf(last.paragraph) + last.end;
  return { prefix: joined.slice(Math.max(0, start - contextLength), start), suffix: joined.slice(end, end + contextLength) };
}

/**
 * After "Fetch again" replaced an article's content, finds each highlight's quote in the new text
 * (telling repeats apart by the text that surrounded it before) and stores its new anchors and DOM
 * ranges. A highlight whose quote is gone keeps its quote and note but is marked `detached`, with
 * no anchors or ranges, so readers list it without drawing it over the wrong words. Notes without a
 * quote, and quotes that were never located in the article, are left alone. Only highlights whose
 * location changed are written, so sync reports just those.
 */
export async function reanchorAnnotations(entryId: string, previousContent: string, content: string): Promise<void> {
  const annotations = await db.annotation.findMany({ where: { entryId, quote: { not: "" } } });
  if (!annotations.length) return;
  const previousParagraphs = articleParagraphs(previousContent);
  const paragraphs = articleParagraphs(content);
  const updates = annotations.flatMap((annotation) => {
    const previousAnchors = parseAnchors(annotation.anchors);
    const wasLocated = previousAnchors.length > 0 || (Array.isArray(annotation.ranges) && annotation.ranges.length > 0) || annotation.detached;
    const anchors = locateQuote(paragraphs, annotation.quote.trim(), quoteContext(previousParagraphs, previousAnchors));
    if (!anchors && !wasLocated) return [];
    const next = anchors
      ? { anchors, ranges: selectorsForAnchors(content, anchors), detached: false }
      : { anchors: [], ranges: [], detached: true };
    const unchanged = next.detached === annotation.detached
      && JSON.stringify(next.anchors) === JSON.stringify(previousAnchors)
      && JSON.stringify(next.ranges) === JSON.stringify(annotation.ranges);
    return unchanged ? [] : [db.annotation.update({
      where: { id: annotation.id },
      data: { anchors: next.anchors as Prisma.InputJsonValue, ranges: next.ranges as Prisma.InputJsonValue, detached: next.detached },
    })];
  });
  if (updates.length) await db.$transaction(updates);
}
