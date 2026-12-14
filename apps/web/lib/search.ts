import { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { containsText, databaseProvider } from "@/lib/database-provider";
import { entryWhere, type EntryFilters } from "@/lib/entry-filters";
import { stripHtml } from "@/lib/text";

/**
 * Bounds each index batch and the final candidate set. Library filters are
 * applied before the result cap so unrelated hits cannot hide eligible entries.
 */
const SEARCH_CANDIDATE_LIMIT = 500;

const MAX_TOKENS = 12;
const MAX_TOKEN_LENGTH = 64;
const SNIPPET_SCAN_LIMIT = 200_000;

/**
 * `index` means a full-text index answered the capability probe; `scan` means
 * the datasource has none and callers should fall back to substring matching.
 */
export type SearchEngine = "index" | "scan";

export type SearchTokens = { terms: string[]; phrases: string[] };

/** A snippet is returned as segments so the caller never has to trust HTML. */
export type SnippetPart = { text: string; match: boolean };

/**
 * Splits a search box entry into quoted phrases and bare words.
 *
 * Everything outside letters, digits, and underscores is discarded, which both
 * mirrors how the `unicode61` tokenizer splits indexed text and removes every
 * character that carries meaning in the FTS5 query grammar. That is what makes
 * the expression below safe to embed rather than escape.
 */
export function tokenizeSearch(term: string): SearchTokens {
  const phrases: string[] = [];
  const rest = term.slice(0, 500).replace(/"([^"]*)"/g, (_, quoted: string) => {
    const words = splitWords(quoted);
    if (words.length) phrases.push(words.join(" "));
    return " ";
  });
  const terms = splitWords(rest).filter((word) => !phrases.includes(word));
  return {
    phrases: [...new Set(phrases)].slice(0, MAX_TOKENS),
    terms: [...new Set(terms)].slice(0, MAX_TOKENS),
  };
}

/**
 * Builds an FTS5 `MATCH` expression. Bare words get a trailing `*` so typing
 * "portab" finds "portable" while the reader is still typing; quoted phrases
 * stay exact. Multiple parts are implicitly ANDed, which matches the
 * expectation that adding a word narrows the result.
 */
export function ftsMatchExpression(tokens: SearchTokens): string | null {
  const parts = [...tokens.phrases.map((phrase) => `"${phrase}"`), ...tokens.terms.map((word) => `"${word}"*`)];
  return parts.length ? parts.join(" ") : null;
}

let capability: Promise<SearchEngine> | null = null;

/**
 * Probes once for the provider's search index; only a missing index falls back
 * to a scan. Connection and permission failures remain visible.
 */
export function searchEngine(): Promise<SearchEngine> {
  capability ??= probeSearchEngine().catch((error) => {
    capability = null;
    throw error;
  });
  return capability;
}

/** Test seam: forget the probed capability so the next call re-probes. */
export function resetSearchEngine(): void {
  capability = null;
}

async function probeSearchEngine(): Promise<SearchEngine> {
  try {
    if (postgresql()) await db.$queryRaw`SELECT "entryId" FROM "EntrySearch" WHERE "document" @@ to_tsquery('simple', unaccent('wallaby')) LIMIT 1`;
    else await db.$queryRaw`SELECT "entryId" FROM "EntrySearch" WHERE "EntrySearch" MATCH 'wallaby' LIMIT 1`;
    return "index";
  } catch (error) {
    if (!missingSearchIndex(error)) throw error;
    return "scan";
  }
}

function postgresql(): boolean {
  return databaseProvider() === "postgresql";
}

export function postgresMatchExpression(tokens: SearchTokens): string | null {
  const parts = [
    ...tokens.phrases.map((phrase) => `(${phrase.split(" ").map((word) => `'${word}'`).join(" <-> ")})`),
    ...tokens.terms.map((word) => `'${word}':*`),
  ];
  return parts.length ? parts.join(" & ") : null;
}

function missingSearchIndex(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2010") return false;
  const message = error.meta?.message;
  return typeof message === "string" && /no such table: ["']?EntrySearch|relation ["']?EntrySearch["']? does not exist|no such module: fts5|syntax error at or near ["']MATCH["']/i.test(message);
}

/**
 * Returns candidate entry ids in relevance order, or `null` when the caller
 * should fall back to substring matching. Titles are weighted well above body
 * text so a search for a word in the headline outranks one buried in prose.
 */
export async function rankedEntryIds(userId: string, term: string, where: Prisma.EntryWhereInput = {}, limit = SEARCH_CANDIDATE_LIMIT): Promise<string[] | null> {
  const tokens = tokenizeSearch(term);
  const match = postgresql() ? postgresMatchExpression(tokens) : ftsMatchExpression(tokens);
  if (!match || (await searchEngine()) !== "index") return null;
  const ranked = await indexedEntryIds(userId, match, where, limit);
  if (!ranked) return null;

  // Tag labels are relational, so they are unioned in behind the ranked hits.
  // Searching for a tag the way you search for prose already worked before the
  // index existed, and losing it here would be a regression.
  const tagged = await db.entry.findMany({
    where: { AND: [where, { userId, tags: { some: { label: containsText(term) } } }] },
    select: { id: true },
    take: limit,
  });
  return [...new Set([...ranked, ...tagged.map(({ id }) => id)])].slice(0, limit);
}

/**
 * Entries that contain any of the words, best first: recall for questions rather than a search
 * box, where requiring every word of a sentence would find nothing. `null` means there is no
 * index and the caller should scan instead.
 */
export async function rankedEntryIdsForAnyTerm(userId: string, terms: string[], where: Prisma.EntryWhereInput = {}, limit = SEARCH_CANDIDATE_LIMIT): Promise<string[] | null> {
  const words = [...new Set(terms.flatMap(splitWords))].slice(0, MAX_TOKENS * 2);
  if (!words.length || (await searchEngine()) !== "index") return null;
  const match = postgresql() ? words.map((word) => `'${word}':*`).join(" | ") : words.map((word) => `"${word}"*`).join(" OR ");
  return indexedEntryIds(userId, match, where, limit);
}

/** Runs a prepared index expression in batches, keeping entries `where` allows, in rank order. */
async function indexedEntryIds(userId: string, match: string, where: Prisma.EntryWhereInput, limit: number): Promise<string[] | null> {
  const ranked: string[] = [];
  try {
    for (let offset = 0; ranked.length < limit; offset += SEARCH_CANDIDATE_LIMIT) {
      const rows = postgresql() ? await db.$queryRaw<{ entryId: string }[]>`
        SELECT "entryId" FROM "EntrySearch", to_tsquery('simple', unaccent(${match})) query
        WHERE "document" @@ query AND "userId" = ${userId}
        ORDER BY ts_rank("document", query) DESC, "entryId"
        LIMIT ${SEARCH_CANDIDATE_LIMIT} OFFSET ${offset}
      ` : await db.$queryRaw<{ entryId: string }[]>`
        SELECT "entryId" FROM "EntrySearch"
        WHERE "EntrySearch" MATCH ${match} AND "userId" = ${userId}
        ORDER BY bm25("EntrySearch", 0.0, 0.0, 10.0, 1.0, 4.0), "entryId"
        LIMIT ${SEARCH_CANDIDATE_LIMIT} OFFSET ${offset}
      `;
      if (!rows.length) break;
      const eligible = await db.entry.findMany({
        where: { AND: [where, { userId, id: { in: rows.map((row) => row.entryId) } }] },
        select: { id: true },
      });
      const ids = new Set(eligible.map((entry) => entry.id));
      ranked.push(...rows.filter((row) => ids.has(row.entryId)).slice(0, limit - ranked.length).map((row) => row.entryId));
      if (rows.length < SEARCH_CANDIDATE_LIMIT) break;
    }
  } catch (error) {
    if (!missingSearchIndex(error)) throw error;
    return null;
  }
  return ranked;
}

type EntryQueryOptions = {
  readingSpeed?: number;
  sameDomain?: string | null;
  entryId?: string | null;
};

export async function resolveEntryQuery(userId: string, filters: EntryFilters, { readingSpeed = 200, sameDomain = null, entryId }: EntryQueryOptions = {}): Promise<{ where: Prisma.EntryWhereInput; ranked: string[] | null }> {
  const candidateWhere = entryWhere(userId, { ...filters, query: "" }, readingSpeed, sameDomain);
  if (entryId) candidateWhere.id = entryId;
  const ranked = filters.query ? await rankedEntryIds(userId, filters.query, candidateWhere) : null;
  const where = entryWhere(userId, filters, readingSpeed, sameDomain, ranked);
  return { where: entryId ? { AND: [where, { id: entryId }] } : where, ranked };
}

type EntryPageArgs = {
  where: Prisma.EntryWhereInput;
  /** Candidate ids in relevance order, or `null` to use `orderBy`. */
  ranked: string[] | null;
  orderBy?: Prisma.EntryOrderByWithRelationInput[];
  page: number;
  pageSize: number;
  includeContent?: boolean;
};

const libraryEntrySelect = {
  id: true,
  title: true,
  videoId: true,
  videoSeconds: true,
  url: true,
  originalPath: true,
  summary: true,
  archived: true,
  starred: true,
  language: true,
  readingTime: true,
  readingProgress: true,
  domainName: true,
  previewPicture: true,
  createdAt: true,
  tags: { select: { id: true, label: true, slug: true } },
} satisfies Prisma.EntrySelect;

export type LibraryEntry = Prisma.EntryGetPayload<{ select: typeof libraryEntrySelect }> & { content?: string };

/**
 * Fetches one page of the library. Without a ranking the database paginates in
 * the requested order directly; with one, the filtered ids are re-sorted into relevance
 * order first, because no relational `ORDER BY` can express "the order this
 * list arrived in".
 */
export async function findEntryPage({ where, ranked, orderBy = [{ createdAt: "desc" }, { id: "desc" }], page, pageSize, includeContent = false }: EntryPageArgs): Promise<{ entries: LibraryEntry[]; total: number }> {
  const select = { ...libraryEntrySelect, content: includeContent };
  if (!ranked) {
    const [entries, total] = await Promise.all([
      db.entry.findMany({ where, select, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
      db.entry.count({ where }),
    ]);
    return { entries, total };
  }

  const rank = new Map(ranked.map((id, index) => [id, index] as const));
  const matching = await db.entry.findMany({ where, select: { id: true } });
  matching.sort((first, second) => (rank.get(first.id) ?? ranked.length) - (rank.get(second.id) ?? ranked.length));
  const ids = matching.slice((page - 1) * pageSize, page * pageSize).map(({ id }) => id);
  const found = await db.entry.findMany({ where: { AND: [where, { id: { in: ids } }] }, select });
  const byId = new Map(found.map((entry) => [entry.id, entry] as const));
  return { entries: ids.flatMap((id) => byId.get(id) ?? []), total: matching.length };
}

/**
 * Cuts a readable window around the first match so a result explains itself.
 * The window is taken from the stored HTML and stripped, then returned as
 * segments — highlighting by building markup would mean re-injecting article
 * HTML into the page.
 */
export function searchSnippet(content: string, tokens: SearchTokens, width = 180): SnippetPart[] | null {
  const needles = [...tokens.phrases, ...tokens.terms].filter(Boolean);
  if (!needles.length || !content) return null;
  const plain = stripHtml(content.slice(0, SNIPPET_SCAN_LIMIT));
  const lower = plain.toLowerCase();
  const first = needles.reduce((earliest, needle) => {
    const at = lower.indexOf(needle);
    return at !== -1 && (earliest === -1 || at < earliest) ? at : earliest;
  }, -1);
  if (first === -1) return null;

  const start = boundary(plain, Math.max(0, first - Math.floor(width / 3)), "forward");
  const end = boundary(plain, Math.min(plain.length, start + width), "back");
  const window = plain.slice(start, end);
  const lowerWindow = window.toLowerCase();

  const ranges: [number, number][] = [];
  for (const needle of needles) {
    for (let at = lowerWindow.indexOf(needle); at !== -1; at = lowerWindow.indexOf(needle, at + needle.length)) {
      ranges.push([at, at + needle.length]);
    }
  }
  ranges.sort((first, second) => first[0] - second[0]);

  const parts: SnippetPart[] = [];
  let cursor = 0;
  for (const [from, to] of ranges) {
    if (to <= cursor) continue;
    const at = Math.max(from, cursor);
    if (at > cursor) parts.push({ text: window.slice(cursor, at), match: false });
    parts.push({ text: window.slice(at, to), match: true });
    cursor = to;
  }
  if (cursor < window.length) parts.push({ text: window.slice(cursor), match: false });
  if (start > 0) parts.unshift({ text: "… ", match: false });
  if (end < plain.length) parts.push({ text: " …", match: false });
  return parts;
}

// Combining marks (\p{M}) belong to their word: vowel signs and viramas in Devanagari, Bengali, Tamil, and
// other scripts, and decomposed accents in Latin ones.
export function splitWords(value: string): string[] {
  return (value.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).map((word) => word.slice(0, MAX_TOKEN_LENGTH));
}

/** Nudges an offset to the nearest word gap so a snippet never starts mid-word. */
function boundary(text: string, offset: number, direction: "forward" | "back"): number {
  if (offset <= 0) return 0;
  if (offset >= text.length) return text.length;
  const limit = 24;
  for (let step = 0; step < limit; step++) {
    const at = direction === "forward" ? offset + step : offset - step;
    if (at <= 0 || at >= text.length) return at <= 0 ? 0 : text.length;
    if (/\s/.test(text[at])) return direction === "forward" ? at + 1 : at;
  }
  return offset;
}
