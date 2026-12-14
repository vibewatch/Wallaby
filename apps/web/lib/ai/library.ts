import type { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { containsText } from "@/lib/database-provider";
import { articleParagraphs, paragraphPages } from "@/lib/ai/sources";
import { rankedEntryIdsForAnyTerm, splitWords } from "@/lib/search";

/**
 * Retrieval for asking the whole library (or one tag of it): the database's full-text index
 * finds the articles that mention the question's words, the articles are split into the same
 * paragraphs the reader and the voice use (`articleParagraphs`), and the paragraphs are ranked
 * with BM25 so only the best few dozen reach the model. No embeddings and no provider calls.
 */

/** Which part of the library a question is about. */
export type LibraryScope = { tag?: string | null; since?: Date | null };

export type RetrievedParagraph = { entryId: string; title: string; url: string; domain: string | null; paragraph: number; page: number | null; text: string; score: number };

/** Paragraphs handed to the model for one question. */
export const libraryParagraphLimit = 40;
/** Articles the index proposes before paragraphs are ranked. */
const candidateEntryLimit = 60;
/** One article should not crowd out the rest of the library. */
const paragraphsPerEntry = 8;
/** A very long paragraph is cut, so 40 of them stay a modest request. */
const paragraphCharacterLimit = 2_400;

/** Words that say what kind of question it is rather than what it is about. */
const stopwords = new Set(`a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only or other our ours out over own said same she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours
  according anything article articles collected discuss discussed does explain find know library mention mentioned mentions read save saved saving say says something tell thing things think wallaby write written wrote`.split(/\s+/));

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A light English stem used as a prefix: "tides" and "tide" both become "tide". */
function stem(word: string): string {
  if (word.length >= 6 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length >= 7 && word.endsWith("ic")) return word.slice(0, -2);
  if (word.length >= 5 && word.endsWith("ies")) return word.slice(0, -3);
  if (word.length >= 5 && (/(?:s|x|z|ch|sh)es$/.test(word) || word.endsWith("ed"))) return word.slice(0, -2);
  if (word.length >= 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * The searchable words of a question: lowercased, without stop words, stemmed. Chinese,
 * Japanese, and Korean runs have no spaces, so they become overlapping two-character pieces.
 */
export function questionTerms(question: string): string[] {
  const terms: string[] = [];
  for (const word of splitWords(question)) {
    if (cjk.test(word)) {
      const characters = [...word];
      if (characters.length === 1) terms.push(word);
      for (let index = 0; index + 1 < characters.length; index += 1) terms.push(characters[index] + characters[index + 1]);
      continue;
    }
    if (stopwords.has(word) || (word.length < 2 && !/\d/.test(word))) continue;
    terms.push(stem(word));
  }
  return [...new Set(terms)].slice(0, 24);
}

/** How many times a term occurs in a paragraph's words (by prefix) or, for CJK pieces, its text. */
function termFrequency(term: string, words: string[], lowerText: string): number {
  if (cjk.test(term)) {
    let count = 0;
    for (let at = lowerText.indexOf(term); at !== -1; at = lowerText.indexOf(term, at + term.length)) count += 1;
    return count;
  }
  return words.filter((word) => (term.length >= 3 ? word.startsWith(term) : word === term)).length;
}

type Candidate = { id: string; title: string; url: string; domainName: string | null; content: string };

/** The entries in scope, for a tag (by label or slug) and a save date. */
export function libraryWhere(userId: string, scope: LibraryScope): Prisma.EntryWhereInput {
  const tag = scope.tag?.trim();
  return {
    userId,
    ...(tag ? { tags: { some: { OR: [{ label: tag }, { slug: tag }] } } } : {}),
    ...(scope.since ? { createdAt: { gte: scope.since } } : {}),
  };
}

/** Articles that mention any of the terms: the index for words, a scan for CJK pieces or without an index. */
async function candidateEntries(userId: string, terms: string[], where: Prisma.EntryWhereInput): Promise<Candidate[]> {
  const words = terms.filter((term) => !cjk.test(term));
  const pieces = terms.filter((term) => cjk.test(term));
  const indexed = words.length ? await rankedEntryIdsForAnyTerm(userId, words, where, candidateEntryLimit) : [];
  const scanTerms = indexed === null ? terms : pieces;
  const scanned = scanTerms.length ? await db.entry.findMany({
    where: { AND: [where, { OR: scanTerms.flatMap((term) => [{ title: containsText(term) }, { content: containsText(term) }]) }] },
    select: { id: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: candidateEntryLimit * 2,
  }) : [];
  const ids = [...new Set([...(indexed ?? []), ...scanned.map(({ id }) => id)])];
  if (!ids.length) return [];
  return db.entry.findMany({ where: { AND: [where, { id: { in: ids } }] }, select: { id: true, title: true, url: true, domainName: true, content: true } });
}

/**
 * Ranks paragraphs with BM25 over the candidate set, with a small boost for words in the
 * article's title, and keeps the best `limit`, at most a few per article.
 */
export function rankParagraphs(entries: Candidate[], terms: string[], limit = libraryParagraphLimit): RetrievedParagraph[] {
  const paragraphs = entries.flatMap((entry) => {
    const titleWords = splitWords(entry.title);
    const titleText = entry.title.toLowerCase();
    return articleParagraphs(entry.content).map((text, paragraph) => {
      const lowerText = text.toLowerCase();
      const words = splitWords(text);
      return { entry, paragraph, text, words, frequencies: terms.map((term) => termFrequency(term, words, lowerText)), inTitle: terms.map((term) => termFrequency(term, titleWords, titleText) > 0) };
    });
  });
  if (!paragraphs.length) return [];
  const averageLength = paragraphs.reduce((total, item) => total + item.words.length, 0) / paragraphs.length || 1;
  const idf = terms.map((_, index) => {
    const containing = paragraphs.filter((item) => item.frequencies[index] > 0).length;
    return Math.log(1 + (paragraphs.length - containing + 0.5) / (containing + 0.5));
  });
  const k1 = 1.2;
  const b = 0.75;
  const base = paragraphs.map((item) => {
    let score = 0;
    let titleBoost = 0;
    item.frequencies.forEach((frequency, index) => {
      if (frequency > 0) score += idf[index] * (frequency * (k1 + 1)) / (frequency + k1 * (1 - b + b * item.words.length / averageLength));
      if (item.inTitle[index]) titleBoost += 0.5 * idf[index];
    });
    return { item, score, titleBoost };
  });
  // A paragraph that answers the question often does not repeat its words ("What causes the
  // tides?" → "The moon's gravity pulls on the oceans"). Paragraphs beside a match, and in an
  // article whose title matches, follow the direct matches with a fraction of their score.
  const scored = base.map(({ item, score, titleBoost }, index) => {
    if (score > 0) return { item, score: score + titleBoost };
    const neighbours = [base[index - 1], base[index + 1]].filter((other) => other && other.item.entry === item.entry).map((other) => other.score);
    return { item, score: 0.3 * Math.max(0, ...neighbours) + 0.3 * titleBoost };
  }).filter(({ score }) => score > 0);
  scored.sort((first, second) => second.score - first.score || first.item.entry.id.localeCompare(second.item.entry.id) || first.item.paragraph - second.item.paragraph);

  const perEntry = new Map<string, number>();
  // PDF paragraphs name their page; worked out once per chosen PDF.
  const pages = new Map<string, (number | null)[]>();
  const pageOf = (entry: Candidate, paragraph: number) => {
    if (!entry.content.includes("data-page")) return null;
    if (!pages.has(entry.id)) pages.set(entry.id, paragraphPages(entry.content));
    return pages.get(entry.id)![paragraph] ?? null;
  };
  const chosen: RetrievedParagraph[] = [];
  for (const { item, score } of scored) {
    const taken = perEntry.get(item.entry.id) ?? 0;
    if (taken >= paragraphsPerEntry) continue;
    perEntry.set(item.entry.id, taken + 1);
    chosen.push({
      entryId: item.entry.id, title: item.entry.title, url: item.entry.url, domain: item.entry.domainName, paragraph: item.paragraph, page: pageOf(item.entry, item.paragraph),
      text: item.text.length > paragraphCharacterLimit ? `${item.text.slice(0, paragraphCharacterLimit)}…` : item.text, score,
    });
    if (chosen.length >= limit) break;
  }
  return chosen;
}

/** The paragraphs of the reader's library most relevant to a question, best first; empty when nothing matches. */
export async function retrieveLibraryParagraphs(userId: string, question: string, scope: LibraryScope = {}, limit = libraryParagraphLimit): Promise<RetrievedParagraph[]> {
  const terms = questionTerms(question);
  if (!terms.length) return [];
  const entries = await candidateEntries(userId, terms, libraryWhere(userId, scope));
  return rankParagraphs(entries, terms, limit);
}
