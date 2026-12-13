import { z } from "zod";

const range = z.object({
  start: z.string().max(2_000),
  startOffset: z.number().int().nonnegative(),
  end: z.string().max(2_000),
  endOffset: z.number().int().nonnegative(),
}).strict();

/** A highlight: the note, the quoted text, and the DOM ranges that locate it in the article. */
export const annotationInput = z.object({
  text: z.string().trim().min(1).max(10_000),
  quote: z.string().max(10_000).default(""),
  ranges: z.array(range).max(20).default([]),
}).strict();

export const annotationChanges = z.object({ text: z.string().trim().min(1).max(10_000) }).strict();
