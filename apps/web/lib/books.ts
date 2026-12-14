import { randomBytes } from "node:crypto";
import { Prisma, type Annotation } from "@prisma/client";
import { z } from "zod";
import { articleParagraphs } from "@/lib/ai/sources";
import { createAnnotation } from "@/lib/annotations";
import { db } from "@/lib/db";
import { finalizeEntryCreation, hashUrl, readingTime } from "@/lib/entries";
import { BOOK_PREFIX, bookUrl } from "@/lib/local-sources";
import { escapeHtml, stripHtml } from "@/lib/text";
import { guessTextLanguage } from "@/lib/text-language";

/**
 * A passage scanned or typed from a paper book. Each book is one entry in the library, its text the
 * passages kept from it in the order they were added, and each passage a highlight on it, so
 * review, search, Ask and the Obsidian export treat book quotes like any other highlight.
 */
export const passageInput = z.object({
  title: z.string().trim().min(1).max(500),
  author: z.string().trim().max(300).default(""),
  passage: z.string().max(10_000).transform(tidyPassage).pipe(z.string().min(1, "Send the passage's text")),
  note: z.string().trim().max(10_000).default(""),
  page: z.number().int().positive().max(100_000).optional(),
}).strict();

export type PassageInput = z.input<typeof passageInput>;

export type BookPassage = { book: { id: string; title: string; author: string }; annotation: Annotation; created: boolean };

/**
 * Text recognized from a photo keeps the page's line breaks and hyphenation. Joins words broken
 * across lines, then lines into one paragraph (a blank line still starts a new one).
 */
export function tidyPassage(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

const CONTENT_ATTEMPTS = 3;

/** Adds a passage to its book, creating the book on its first passage, and highlights it. */
export async function addBookPassage(userId: string, raw: PassageInput): Promise<BookPassage> {
  const input = passageInput.parse(raw);
  const url = bookUrl(input.title, input.author);
  const urlHash = hashUrl(url);
  const paragraphs = input.passage.split("\n\n");
  const quote = paragraphs.join(" ");
  const html = paragraphs.map((paragraph) => `<p${input.page ? ` data-page="${input.page}"` : ""}>${escapeHtml(paragraph)}</p>`).join("");

  for (let attempt = 1; ; attempt++) {
    const existing = await db.entry.findUnique({ where: { userId_urlHash: { userId, urlHash } }, select: { id: true, title: true, content: true, annotations: { where: { quote }, take: 1 } } });
    if (existing?.annotations[0]) return { book: { id: existing.id, title: existing.title, author: input.author }, annotation: existing.annotations[0], created: false };
    if (!existing) {
      try {
        const entry = await db.entry.create({ data: bookEntry(userId, input, url, urlHash, html), select: { id: true, title: true, content: true } });
        await finalizeEntryCreation(userId, entry.id);
        return { book: { id: entry.id, title: entry.title, author: input.author }, annotation: await highlight(userId, entry, quote, input.note), created: true };
      } catch (error) {
        // Another request created the book first: add to it instead.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && attempt < CONTENT_ATTEMPTS) continue;
        throw error;
      }
    }
    // A passage already in the book (scanned twice, its highlight since deleted) isn't added again.
    const known = articleParagraphs(existing.content);
    const content = paragraphs.every((paragraph) => known.includes(paragraph)) ? existing.content : existing.content + html;
    if (content !== existing.content) {
      const text = stripHtml(content);
      // Only over the content just read, so two passages added at once can't drop one another.
      const { count } = await db.entry.updateMany({
        where: { id: existing.id, userId, content: existing.content },
        data: { content, readingTime: readingTime(text), summary: summaryOf(text) },
      });
      if (!count) {
        if (attempt < CONTENT_ATTEMPTS) continue;
        throw new Error("The book kept changing while the passage was added");
      }
    }
    return { book: { id: existing.id, title: existing.title, author: input.author }, annotation: await highlight(userId, { id: existing.id, content }, quote, input.note), created: true };
  }
}

/** The reader's books, most recently added to first, to pick from when adding a passage. */
export async function listBooks(userId: string, limit = 50) {
  const entries = await db.entry.findMany({
    where: { userId, url: { startsWith: BOOK_PREFIX } },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: { id: true, title: true, publishedBy: true, updatedAt: true, _count: { select: { annotations: true } } },
  });
  return entries.map((entry) => ({
    id: entry.id,
    title: entry.title,
    author: Array.isArray(entry.publishedBy) && typeof entry.publishedBy[0] === "string" ? entry.publishedBy[0] : "",
    passages: entry._count.annotations,
    updatedAt: entry.updatedAt.toISOString(),
  }));
}

function bookEntry(userId: string, input: z.output<typeof passageInput>, url: string, urlHash: string, content: string): Prisma.EntryUncheckedCreateInput {
  const text = stripHtml(content);
  return {
    userId,
    uid: randomBytes(12).toString("base64url").slice(0, 23),
    title: input.title,
    url,
    givenUrl: url,
    urlHash,
    content,
    summary: summaryOf(text),
    publishedBy: input.author ? [input.author] : [],
    // Rules and search can find every book by its source: `domainName = "book"`.
    domainName: "book",
    mimeType: "text/html",
    language: guessTextLanguage(text),
    readingTime: readingTime(text),
  };
}

function summaryOf(text: string): string {
  return text.length > 250 ? `${text.slice(0, 250).replace(/\s+\S*$/, "")} …` : text;
}

function highlight(userId: string, entry: { id: string; content: string }, quote: string, note: string): Promise<Annotation> {
  return createAnnotation(userId, entry, { quote, text: note, color: "yellow" }, { strict: false });
}
