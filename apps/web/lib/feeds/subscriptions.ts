import { createHash } from "node:crypto";

import type { FeedSubscription, Prisma } from "@prisma/client";
import { HttpFetcher, normalizeUrl, type Fetcher, type FetchResult } from "@wallaby/extractor";

import { db } from "@/lib/db";
import { discoverFeeds, parseFeed, type FeedItemData, type OpmlOutline, type ParsedFeed } from "@/lib/feeds/parse";
import { enqueueNormalizedImport } from "@/lib/import-queue";
import type { NormalizedImportEntry } from "@/lib/importers";
import { parseTags } from "@/lib/text";
import { log } from "@/lib/log";
import { runWorkerLoop, trackJob } from "@/lib/worker-jobs";

export const FEED_CHECK_INTERVAL_MS = 60 * 60 * 1_000;
/** A new subscription imports only this many of the feed's latest items; the rest are marked seen. */
const FIRST_IMPORT_LIMIT = 10;
const MAXIMUM_BACKOFF_MS = 24 * 60 * 60 * 1_000;
/** A feed that publishes more than this between two checks has its oldest new items skipped. */
const MAXIMUM_ITEMS_PER_CHECK = 50;
const MAXIMUM_OPML_FEEDS = 500;
/** How long a worker holds a feed it is checking before another worker may take it. */
const CHECK_LEASE_MS = 10 * 60 * 1_000;

const FEED_ACCEPT = "application/rss+xml, application/atom+xml, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.5, */*;q=0.1";

/**
 * Every feed request goes through the extractor's fetcher, so the same public-address checks
 * (including the connection-time DNS check) apply as to saving an article.
 */
function feedFetcher(): Fetcher {
  return new HttpFetcher({
    maxRedirects: 5,
    maxResponseBytes: 5 * 1024 * 1024,
    requestTimeoutMs: 15_000,
    userAgent: "Wallaby feed reader/0.1 (+https://github.com/vibewatch/Wallaby)",
    archiveFallback: false,
  });
}

/** Nothing at the address is, or links to, an RSS or Atom feed. */
export class FeedNotFoundError extends Error {
  constructor(message = "No RSS or Atom feed was found at that address") {
    super(message);
    this.name = "FeedNotFoundError";
  }
}

class FeedFetchError extends Error {
  constructor(status: number) {
    super(`The feed answered HTTP ${status}`);
    this.name = "FeedFetchError";
  }
}

function itemKey(item: FeedItemData): string {
  return createHash("sha256").update(item.id).digest("hex");
}

async function fetchFeed(fetcher: Fetcher, url: string, validators: { etag?: string | null; lastModified?: string | null } = {}): Promise<FetchResult> {
  const headers: Record<string, string> = { accept: FEED_ACCEPT };
  if (validators.etag) headers["if-none-match"] = validators.etag;
  if (validators.lastModified) headers["if-modified-since"] = validators.lastModified;
  const result = await fetcher.fetch(new URL(url), headers);
  if (result.status >= 400) throw new FeedFetchError(result.status);
  return result;
}

/**
 * The feed at `address`: the address itself when it is a feed, or else the first feed the page
 * links to with `<link rel="alternate">` (autodiscovery).
 */
async function resolveFeed(address: string, fetcher: Fetcher = feedFetcher()): Promise<{ url: string; feed: ParsedFeed; response: FetchResult }> {
  let url: URL;
  try { url = normalizeUrl(address); }
  catch { throw new FeedNotFoundError("Enter the address of a feed or of a website"); }
  const response = await fetchFeed(fetcher, url.toString());
  const feed = parseFeed(response.body, response.url);
  if (feed) return { url: response.url, feed, response };
  for (const candidate of discoverFeeds(response.body, response.url).slice(0, 3)) {
    try {
      const linked = await fetchFeed(fetcher, candidate);
      const parsed = parseFeed(linked.body, linked.url);
      if (parsed) return { url: linked.url, feed: parsed, response: linked };
    } catch {
      // Try the next advertised feed.
    }
  }
  throw new FeedNotFoundError();
}

export type FeedJson = ReturnType<typeof serializeFeed>;

export function serializeFeed(subscription: FeedSubscription) {
  return {
    id: subscription.id,
    url: subscription.url,
    siteUrl: subscription.siteUrl,
    title: subscription.title,
    tags: Array.isArray(subscription.tags) ? subscription.tags.filter((tag): tag is string => typeof tag === "string") : [],
    lastCheckedAt: subscription.lastCheckedAt?.toISOString() ?? null,
    nextCheckAt: subscription.nextCheckAt.toISOString(),
    error: subscription.error,
    failures: subscription.failures,
    createdAt: subscription.createdAt.toISOString(),
  };
}

/**
 * Subscribes to the feed at (or linked from) `address` and imports its latest items. Subscribing
 * again to the same feed returns the existing subscription.
 */
export async function subscribeToFeed(userId: string, input: { url: string; tags?: string[] | string }, options: { fetcher?: Fetcher; now?: Date } = {}) {
  const now = options.now ?? new Date();
  const { url, feed, response } = await resolveFeed(input.url, options.fetcher);
  const existing = await db.feedSubscription.findUnique({ where: { userId_url: { userId, url } } });
  if (existing) return { subscription: existing, created: false as const };
  const subscription = await db.feedSubscription.create({
    data: { userId, url, siteUrl: feed.siteUrl, title: (feed.title || new URL(url).hostname).slice(0, 300), tags: parseTags(input.tags) },
  });
  return { subscription: await recordFeedDocument(subscription, feed, response, now), created: true as const };
}

/** Adds every feed of an OPML file not already subscribed; the worker fetches them on its next pass. */
export async function importOpmlSubscriptions(userId: string, outlines: OpmlOutline[], tags: string[] = []) {
  if (outlines.length > MAXIMUM_OPML_FEEDS) throw new FeedNotFoundError(`An OPML import is limited to ${MAXIMUM_OPML_FEEDS} feeds`);
  const existing = new Set((await db.feedSubscription.findMany({ where: { userId }, select: { url: true } })).map(({ url }) => url));
  const fresh = outlines.filter((outline) => !existing.has(outline.url));
  if (fresh.length) {
    await db.feedSubscription.createMany({
      data: fresh.map((outline) => ({ userId, url: outline.url, siteUrl: outline.siteUrl, title: (outline.title || new URL(outline.url).hostname).slice(0, 300), tags })),
    });
  }
  return { added: fresh.length, skipped: outlines.length - fresh.length };
}

/**
 * Checks one feed with a conditional request. New items go to the import queue; failures are
 * recorded on the subscription and push its next check further out each time.
 */
export async function checkFeedSubscription(subscription: FeedSubscription, options: { fetcher?: Fetcher; now?: Date } = {}): Promise<FeedSubscription> {
  const now = options.now ?? new Date();
  try {
    const response = await fetchFeed(options.fetcher ?? feedFetcher(), subscription.url, subscription);
    if (response.status === 304) {
      return await db.feedSubscription.update({ where: { id: subscription.id }, data: { lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + FEED_CHECK_INTERVAL_MS), failures: 0, error: null } });
    }
    const feed = parseFeed(response.body, response.url);
    if (!feed) throw new FeedNotFoundError("The address no longer serves an RSS or Atom feed");
    return await recordFeedDocument(subscription, feed, response, now);
  } catch (error) {
    const failures = subscription.failures + 1;
    const message = error instanceof Error ? error.message.slice(0, 500) : "The feed could not be checked";
    return db.feedSubscription.update({
      where: { id: subscription.id },
      data: { failures, error: message, nextCheckAt: new Date(now.getTime() + feedBackoffMs(failures)) },
    });
  }
}

/** One hour after the first failure, then doubling, at most a day. */
export function feedBackoffMs(failures: number): number {
  return Math.min(MAXIMUM_BACKOFF_MS, FEED_CHECK_INTERVAL_MS * 2 ** Math.max(0, failures - 1));
}

/** How stale an item's last-seen time may get before a check that lists it again refreshes it. */
const FEED_ITEM_SEEN_REFRESH_MS = 24 * 60 * 60_000;

async function recordFeedDocument(subscription: FeedSubscription, feed: ParsedFeed, response: FetchResult, now: Date): Promise<FeedSubscription> {
  const firstCheck = !subscription.lastCheckedAt;
  const unique = new Map<string, FeedItemData>();
  for (const item of feed.items) if (!unique.has(itemKey(item))) unique.set(itemKey(item), item);
  const seen = new Set((await db.feedItem.findMany({ where: { subscriptionId: subscription.id, key: { in: [...unique.keys()] } }, select: { key: true } })).map(({ key }) => key));
  const fresh = [...unique].filter(([key]) => !seen.has(key));
  // Newest first by date where the feed gives one, otherwise in the feed's own order (newest first by convention).
  const newestFirst = fresh.map(([key, item], index) => ({ key, item, index })).sort((a, b) => (b.item.publishedAt?.getTime() ?? -Infinity) - (a.item.publishedAt?.getTime() ?? -Infinity) || a.index - b.index);
  const toImport = newestFirst.slice(0, firstCheck ? FIRST_IMPORT_LIMIT : MAXIMUM_ITEMS_PER_CHECK);
  const tags = Array.isArray(subscription.tags) ? subscription.tags.filter((tag): tag is string => typeof tag === "string") : [];

  if (toImport.length) {
    // Oldest first, so the library's newest-first order matches the feed's.
    const entries: NormalizedImportEntry[] = [...toImport].reverse().map(({ item }) => ({
      url: item.url,
      title: item.title ?? undefined,
      tags,
      archived: false,
      starred: false,
      publishedAt: item.publishedAt ?? undefined,
      publishedBy: item.authors.slice(0, 20),
      annotations: [],
    }));
    await enqueueNormalizedImport(subscription.userId, "feed", entries);
  }
  const data: Prisma.FeedSubscriptionUpdateInput = {
    etag: header(response, "etag"),
    lastModified: header(response, "last-modified"),
    siteUrl: subscription.siteUrl ?? feed.siteUrl,
    lastCheckedAt: now,
    nextCheckAt: new Date(now.getTime() + FEED_CHECK_INTERVAL_MS),
    failures: 0,
    error: null,
  };
  const [, , updated] = await db.$transaction([
    db.feedItem.createMany({ data: fresh.map(([key, item]) => ({ subscriptionId: subscription.id, key, url: item.url, createdAt: now })) }),
    // Items the feed still lists count as seen now (at most daily), so pruning never forgets one
    // the feed would bring back.
    db.feedItem.updateMany({ where: { subscriptionId: subscription.id, key: { in: [...seen] }, createdAt: { lt: new Date(now.getTime() - FEED_ITEM_SEEN_REFRESH_MS) } }, data: { createdAt: now } }),
    db.feedSubscription.update({ where: { id: subscription.id }, data }),
  ]);
  return updated;
}

function header(response: FetchResult, name: string): string | null {
  const value = Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return typeof value === "string" && value.length <= 500 ? value : null;
}

/** Feeds one pass takes, and how many of them are checked at once. */
const FEEDS_PER_PASS = 20;
const FEED_CONCURRENCY = 4;

/** Checks the feeds that are due, each claimed first so two workers never check one feed at once. */
export async function checkDueFeeds(options: { fetcher?: Fetcher; now?: Date; limit?: number } = {}): Promise<number> {
  return (await checkDueFeedBatch(options)).checked;
}

/**
 * One pass over the feeds that are due, oldest first, a few at a time: how many were due (at most
 * `limit`), how many were checked, and how many of those are failing.
 */
export async function checkDueFeedBatch(options: { fetcher?: Fetcher; now?: Date; limit?: number; concurrency?: number } = {}): Promise<{ due: number; checked: number; failing: number }> {
  const now = options.now ?? new Date();
  const due = await db.feedSubscription.findMany({ where: { nextCheckAt: { lte: now } }, orderBy: { nextCheckAt: "asc" }, take: options.limit ?? FEEDS_PER_PASS });
  let checked = 0;
  let failing = 0;
  let next = 0;
  const check = async () => {
    while (next < due.length) {
      const subscription = due[next++]!;
      const claimed = await db.feedSubscription.updateMany({
        where: { id: subscription.id, nextCheckAt: subscription.nextCheckAt },
        data: { nextCheckAt: new Date(now.getTime() + CHECK_LEASE_MS) },
      });
      if (claimed.count !== 1) continue;
      const updated = await checkFeedSubscription(subscription, options);
      checked += 1;
      if (updated.failures > 0) failing += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? FEED_CONCURRENCY, due.length) }, check));
  return { due: due.length, checked, failing };
}

/**
 * The worker's feed loop: checks what is due, straight away again while a pass found a full batch
 * due, otherwise every `pollMs` (a minute). Logs `feeds.checked` for each pass that checked any.
 */
export async function runFeedWorker(options: { once?: boolean; signal?: AbortSignal; pollMs?: number; fetcher?: Fetcher; limit?: number } = {}): Promise<number> {
  let checked = 0;
  const limit = options.limit ?? FEEDS_PER_PASS;
  await runWorkerLoop("feeds", { once: options.once, signal: options.signal, idleMs: options.pollMs ?? 60_000, failureEvent: "feeds.check_failed" }, async () => {
    const pass = await trackJob("feed_check", {}, () => checkDueFeedBatch({ fetcher: options.fetcher, limit }), (result) => result.due ? "succeeded" : null);
    checked += pass.checked;
    if (pass.checked) log("info", "feeds.checked", { checked: pass.checked, failing: pass.failing });
    return pass.due >= limit;
  });
  return checked;
}
