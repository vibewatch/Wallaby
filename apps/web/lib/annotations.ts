import type { Annotation, Prisma } from "@prisma/client";

import { articleParagraphs } from "@/lib/ai/sources";
import { locateQuote, selectorsForAnchors, type Anchor } from "@/lib/annotation-anchors";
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
