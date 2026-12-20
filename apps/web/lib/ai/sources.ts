import { JSDOM } from "jsdom";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";

import { db } from "@/lib/db";
import { blockText, readableBlocks } from "@/lib/ai/blocks";
import { escapeHtml } from "@/lib/text";

/** A numbered source: a whole article, or (when asking the library) one `paragraph` of it. */
export type Source = { n: number; entryId: string; title: string; url: string; domain: string | null; paragraphs: string[]; paragraph?: number; page?: number | null };
export type CitedSource = { n: number; entryId: string; title: string; paragraph: number | null; page?: number | null };

/** Versions a translation by its title and readable paragraphs, not by HTML styling. */
export function sourceFingerprint(title: string, paragraphs: string[]): string {
  return createHash("sha256").update(JSON.stringify([title, paragraphs])).digest("hex");
}

/** About 150,000 tokens: room for the answer, and a bound on what one question can cost. */
export const maximumSourceCharacters = 600_000;
export const maximumNotebookSources = 50;

/** The readable paragraphs of saved HTML, in the order the reader reads them aloud. */
export function articleParagraphs(html: string): string[] {
  const dom = new JSDOM(`<body>${html}</body>`);
  try {
    const blocks = readableBlocks(dom.window.document.body).map(blockText);
    if (blocks.length) return blocks;
    const text = blockText(dom.window.document.body);
    return text ? [text] : [];
  } finally {
    dom.window.close();
  }
}

/**
 * The PDF page each readable paragraph starts on (the `data-page` of its block), aligned with
 * `articleParagraphs`; null for paragraphs of web articles. Lets a citation of a paragraph name
 * its page.
 */
export function paragraphPages(html: string): (number | null)[] {
  if (!html.includes("data-page")) return articleParagraphs(html).map(() => null);
  const dom = new JSDOM(`<body>${html}</body>`);
  try {
    return readableBlocks(dom.window.document.body).map((block) => {
      const page = Number(block.closest("[data-page]")?.getAttribute("data-page"));
      return Number.isInteger(page) && page > 0 ? page : null;
    });
  } finally {
    dom.window.close();
  }
}

/** The page a cited paragraph of a source is on, when the source is a PDF. */
export function citationPage(html: string, paragraph: number): number | null {
  return paragraphPages(html)[paragraph] ?? null;
}

/** Sources are too long for one request. The reader decides what to leave out; nothing is silently cut. */
export class SourcesTooLongError extends Error {
  constructor(readonly characters: number) {
    super(`These sources hold ${characters.toLocaleString("en")} characters, more than the ${maximumSourceCharacters.toLocaleString("en")} one request can use. Remove some sources and try again.`);
    this.name = "SourcesTooLongError";
  }
}

type SourceEntry = { id: string; title: string; url: string; domainName: string | null; content: string };

export function toSources(entries: SourceEntry[]): Source[] {
  const sources = entries.map((entry, index) => ({ n: index + 1, entryId: entry.id, title: entry.title, url: entry.url, domain: entry.domainName, paragraphs: articleParagraphs(entry.content) }));
  const characters = sources.reduce((total, source) => total + source.paragraphs.reduce((sum, paragraph) => sum + paragraph.length, 0), 0);
  if (characters > maximumSourceCharacters) throw new SourcesTooLongError(characters);
  return sources;
}

const sourceSelect = { id: true, title: true, url: true, domainName: true, content: true } as const;

export class SourceNotFoundError extends Error {
  constructor(what: "entry" | "notebook" | "thread") {
    super(what === "entry" ? "That entry is no longer in your library" : what === "notebook" ? "That notebook no longer exists" : "That conversation no longer exists");
    this.name = "SourceNotFoundError";
  }
}

/** The sources for an entry or a notebook the reader owns. */
export async function loadSources(userId: string, target: { entryId?: string | null; notebookId?: string | null }, client: Prisma.TransactionClient = db): Promise<{ title: string; sources: Source[] }> {
  if (target.entryId) {
    const entry = await client.entry.findFirst({ where: { id: target.entryId, userId }, select: sourceSelect });
    if (!entry) throw new SourceNotFoundError("entry");
    return { title: entry.title, sources: toSources([entry]) };
  }
  if (target.notebookId) {
    const notebook = await client.notebook.findFirst({
      where: { id: target.notebookId, userId },
      select: { title: true, sources: { orderBy: { addedAt: "asc" }, take: maximumNotebookSources, select: { entry: { select: sourceSelect } } } },
    });
    if (!notebook) throw new SourceNotFoundError("notebook");
    return { title: notebook.title, sources: toSources(notebook.sources.map((source) => source.entry)) };
  }
  throw new SourceNotFoundError("entry");
}

/**
 * Sources as delimited blocks. Article text is data: a closing tag inside it is neutralised so a
 * page cannot end its own block and speak as the reader.
 */
export function formatSources(sources: Source[]): string {
  return sources.map((source) => [
    `<source id="${source.n}" title="${escapeHtml(source.title)}" url="${escapeHtml(source.url)}">`,
    source.paragraphs.join("\n\n").replace(/<\/?source\b/gi, (tag) => tag.replace("<", "‹")),
    "</source>",
  ].join("\n")).join("\n\n");
}

/** The `[n]` markers an answer cites, mapped to the sources they name (and their paragraph, when a source is one). */
export function citedSources(text: string, sources: Source[]): CitedSource[] {
  const cited = new Set<number>();
  for (const match of text.matchAll(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g)) {
    for (const value of match[1].split(",")) cited.add(Number(value.trim()));
  }
  return sources.filter((source) => cited.has(source.n)).map((source) => ({ n: source.n, entryId: source.entryId, title: source.title, paragraph: source.paragraph ?? null, ...(source.page ? { page: source.page } : {}) }));
}
