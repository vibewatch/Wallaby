import { z } from "zod";

export const highlightColors = ["yellow", "green", "blue", "pink", "purple"] as const;
export type HighlightColor = (typeof highlightColors)[number];

const range = z.object({
  start: z.string().max(2_000),
  startOffset: z.number().int().nonnegative(),
  end: z.string().max(2_000),
  endOffset: z.number().int().nonnegative(),
}).strict();

/**
 * A highlight and its note. Clients either send the quote with the DOM `ranges` they selected
 * (the web reader), or just the quote with up to 32 characters of context on each side (apps
 * that cannot read DOM ranges); the server finds the quote in the article either way.
 */
export const annotationInput = z.object({
  text: z.string().trim().max(10_000).default(""),
  quote: z.string().max(10_000).default(""),
  prefix: z.string().max(256).optional(),
  suffix: z.string().max(256).optional(),
  color: z.enum(highlightColors).default("yellow"),
  ranges: z.array(range).max(20).optional(),
}).strict().refine((input) => input.text.trim() || input.quote.trim(), { message: "Send a quote, a note, or both", path: ["quote"] });

export type AnnotationInput = z.infer<typeof annotationInput>;

export const annotationChanges = z.object({
  text: z.string().trim().max(10_000).optional(),
  color: z.enum(highlightColors).optional(),
}).strict().refine((changes) => changes.text !== undefined || changes.color !== undefined, { message: "Send text or color" });
