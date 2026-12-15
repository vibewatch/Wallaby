import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { workspacePath } from "@/lib/workspace-path";

const webRoot = new URL("../..", import.meta.url).pathname;
const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

/**
 * Feeds are served by a real HTTP server on loopback. Wallaby refuses private addresses, so the
 * test publishes the server under a public address (`PUBLIC`): requests pass the same
 * public-address checks as in production, and only the final connection is redirected here.
 */
const PUBLIC = "https://93.184.216.34";

type Served = { status?: number; body?: string; type?: string; headers?: Record<string, string> };
const routes = new Map<string, (headers: IncomingHttpHeaders) => Served>();
const requests: { path: string; headers: IncomingHttpHeaders }[] = [];
let server: Server;
let origin: string;

const saved: Record<string, string | undefined> = {};
let directory: string;
let db: typeof import("@/lib/db").db;
let feeds: typeof import("@/lib/feeds/subscriptions");
let parse: typeof import("@/lib/feeds/parse");
let queue: typeof import("@/lib/import-queue");
let userId: string;

function rss(items: { id: string; title: string; date: Date }[], title = "Harbour Log"): string {
  return `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${title}</title><link>${PUBLIC}/blog</link>${items.map((item) => `<item><guid isPermaLink="false">${item.id}</guid><title>${item.title}</title><link>${PUBLIC}/posts/${item.id}</link><pubDate>${item.date.toUTCString()}</pubDate><dc:creator>Ada</dc:creator></item>`).join("")}</channel></rss>`;
}

/** A feed with an ETag that answers a matching `If-None-Match` with 304. */
function serveFeed(path: string, document: () => string, etag: () => string) {
  routes.set(path, (headers): Served => headers["if-none-match"] === etag()
    ? { status: 304, headers: { etag: etag() } }
    : { body: document(), type: "application/rss+xml", headers: { etag: etag(), "last-modified": "Mon, 14 Dec 2026 08:00:00 GMT" } });
}

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 8));

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    requests.push({ path, headers: request.headers });
    const route = routes.get(path) ?? (path.startsWith("/posts/") ? (): Served => ({ body: `<html><head><title>Post ${path.slice(7)}</title></head><body><article><h1>Post ${path.slice(7)}</h1><p>${"The tide came in over the harbour wall. ".repeat(30)}</p></article></body></html>`, type: "text/html" }) : null);
    const served: Served = route?.(request.headers) ?? { status: 404, body: "Not found" };
    response.writeHead(served.status ?? 200, { "content-type": served.type ?? "text/plain", ...served.headers });
    response.end(served.status === 304 ? undefined : served.body ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  directory = join(".test-runs", `feeds-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "feeds.db")}`;
  for (const [name, value] of Object.entries({ DATABASE_URL: databaseUrl, WALLABY_MEDIA_DIR: resolve(directory, "media") })) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = (await import("@/lib/db")).db;
  feeds = await import("@/lib/feeds/subscriptions");
  parse = await import("@/lib/feeds/parse");
  queue = await import("@/lib/import-queue");
  userId = (await db.user.create({ data: { username: `feeds-${randomUUID().slice(0, 8)}`, preference: { create: {} } } })).id;
});

beforeEach(() => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit & { dispatcher?: unknown } = {}) => {
    const url = input.toString();
    if (!url.startsWith(PUBLIC)) throw new TypeError(`Unexpected request to ${url}`);
    // Without Wallaby's public-only connection pool, which would refuse loopback.
    const response = await realFetch(origin + url.slice(PUBLIC.length), { ...init, dispatcher: undefined } as RequestInit);
    // As the server answered at its public address.
    return new Response(response.status === 304 ? null : await response.arrayBuffer(), { status: response.status, headers: response.headers });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  requests.length = 0;
  routes.clear();
  await db.importJob.deleteMany({ where: { userId } });
  await db.feedSubscription.deleteMany({ where: { userId } });
});

afterAll(async () => {
  await db?.$disconnect();
  await new Promise((done) => server?.close(done));
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(directory, { recursive: true, force: true });
});

async function queuedUrls(): Promise<string[][]> {
  const jobs = await db.importJob.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, include: { items: { orderBy: { position: "asc" } } } });
  return jobs.map((job) => job.items.map((item) => (item.payload as { url: string }).url));
}

describe("feed subscriptions", () => {
  it("finds the feed from a page, imports only the latest ten items, and then only new ones", async () => {
    let items = Array.from({ length: 25 }, (_, index) => ({ id: `post-${index + 1}`, title: `Post ${index + 1}`, date: day(index + 1) }));
    let version = 1;
    routes.set("/blog", () => ({ type: "text/html", body: `<html><head><link rel="alternate" type="application/rss+xml" title="Harbour Log" href="/feed.xml"></head><body>Blog</body></html>` }));
    serveFeed("/feed.xml", () => rss(items), () => `"v${version}"`);

    const now = day(26);
    const { subscription, created } = await feeds.subscribeToFeed(userId, { url: `${PUBLIC}/blog`, tags: "harbour, news" }, { now });
    expect(created).toBe(true);
    expect(subscription).toMatchObject({ url: `${PUBLIC}/feed.xml`, title: "Harbour Log", siteUrl: `${PUBLIC}/blog`, etag: '"v1"', failures: 0, error: null });
    // The ten newest, oldest first so the library lists them newest first.
    expect(await queuedUrls()).toEqual([Array.from({ length: 10 }, (_, index) => `${PUBLIC}/posts/post-${16 + index}`)]);
    expect(await db.feedItem.count({ where: { subscriptionId: subscription.id } })).toBe(25);

    // Subscribing again finds the same subscription and imports nothing.
    expect((await feeds.subscribeToFeed(userId, { url: `${PUBLIC}/feed.xml` }, { now })).created).toBe(false);
    expect(await queuedUrls()).toHaveLength(1);

    // Unchanged: a conditional request, answered 304.
    requests.length = 0;
    const unchanged = await feeds.checkFeedSubscription(subscription, { now: day(27) });
    expect(requests.map((request) => [request.path, request.headers["if-none-match"], request.headers["if-modified-since"]])).toEqual([["/feed.xml", '"v1"', "Mon, 14 Dec 2026 08:00:00 GMT"]]);
    expect(unchanged.lastCheckedAt).toEqual(day(27));
    expect(unchanged.nextCheckAt).toEqual(new Date(day(27).getTime() + feeds.FEED_CHECK_INTERVAL_MS));
    expect(await queuedUrls()).toHaveLength(1);

    // Two new items, and an old one republished with a new date: only the new ones are queued.
    items = [{ id: "post-27", title: "Post 27", date: day(28) }, { id: "post-26", title: "Post 26", date: day(27) }, { id: "post-3", title: "Post 3 (updated)", date: day(28) }, ...items];
    version = 2;
    const changed = await feeds.checkFeedSubscription(unchanged, { now: day(28) });
    expect(changed.etag).toBe('"v2"');
    expect((await queuedUrls())[1]).toEqual([`${PUBLIC}/posts/post-26`, `${PUBLIC}/posts/post-27`]);
    // Items still listed count as seen at this check, so pruning keeps them.
    expect(await db.feedItem.count({ where: { subscriptionId: subscription.id, createdAt: day(28) } })).toBe(27);

    // The import pipeline saves them with the subscription's tags.
    for (const job of await db.importJob.findMany({ where: { userId } })) await queue.processImportJob(job.id);
    const saved = await db.entry.findFirstOrThrow({ where: { userId, url: `${PUBLIC}/posts/post-27` }, include: { tags: true } });
    expect(saved.tags.map((tag) => tag.label).sort()).toEqual(["harbour", "news"]);
    expect(await db.entry.count({ where: { userId } })).toBe(12);
  });

  it("backs off a failing feed, keeps its error, and recovers", async () => {
    let failing = true;
    routes.set("/flaky.xml", () => failing ? { status: 500, body: "Down" } : { type: "application/atom+xml", body: `<feed xmlns="http://www.w3.org/2005/Atom"><title>Flaky</title><entry><id>urn:1</id><title>One</title><link href="${PUBLIC}/posts/one"/><updated>2026-12-01T00:00:00Z</updated></entry></feed>` });
    const subscription = await db.feedSubscription.create({ data: { userId, url: `${PUBLIC}/flaky.xml`, title: "Flaky", tags: [] } });

    const first = await feeds.checkFeedSubscription(subscription, { now: day(10) });
    expect(first).toMatchObject({ failures: 1, error: "The feed answered HTTP 500", lastCheckedAt: null });
    expect(first.nextCheckAt).toEqual(new Date(day(10).getTime() + 60 * 60 * 1_000));
    const second = await feeds.checkFeedSubscription(first, { now: day(11) });
    expect(second.failures).toBe(2);
    expect(second.nextCheckAt).toEqual(new Date(day(11).getTime() + 2 * 60 * 60 * 1_000));
    expect(feeds.feedBackoffMs(20)).toBe(24 * 60 * 60 * 1_000);

    failing = false;
    const recovered = await feeds.checkFeedSubscription(second, { now: day(12) });
    expect(recovered).toMatchObject({ failures: 0, error: null });
    expect(await queuedUrls()).toEqual([[`${PUBLIC}/posts/one`]]);
  });

  it("checks only feeds that are due, through the worker", async () => {
    serveFeed("/due.xml", () => rss([{ id: "a", title: "A", date: day(1) }]), () => '"due"');
    await db.feedSubscription.create({ data: { userId, url: `${PUBLIC}/due.xml`, title: "Due", tags: [], nextCheckAt: day(1) } });
    await db.feedSubscription.create({ data: { userId, url: `${PUBLIC}/later.xml`, title: "Later", tags: [], nextCheckAt: day(30) } });
    expect(await feeds.checkDueFeeds({ now: day(2) })).toBe(1);
    expect(requests.map((request) => request.path)).toEqual(["/due.xml"]);
    expect(await feeds.checkDueFeeds({ now: day(2) })).toBe(0);
  });

  it("checks a backlog of due feeds in one go, a few at a time", async () => {
    await db.feedSubscription.deleteMany({});
    const past = new Date(Date.now() - 60_000);
    await db.feedSubscription.createMany({ data: Array.from({ length: 7 }, (_, index) => ({ userId, url: `${PUBLIC}/backlog-${index}.xml`, title: `Backlog ${index}`, tags: [], nextCheckAt: past })) });
    let inFlight = 0;
    let most = 0;
    const fetcher = {
      async fetch(url: URL) {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((done) => setTimeout(done, 30));
        inFlight -= 1;
        return { status: 304, body: "", url: url.toString(), headers: {}, mimeType: null };
      },
    };
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    // Three passes of at most three feeds, without the minute's wait between them.
    expect(await feeds.runFeedWorker({ once: true, fetcher, limit: 3, pollMs: 60_000 })).toBe(7);
    expect(await db.feedSubscription.count({ where: { nextCheckAt: { lte: new Date() } } })).toBe(0);
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(3);
    const lines = info.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>).filter((line) => line.event === "feeds.checked");
    expect(lines.map((line) => line.checked)).toEqual([3, 3, 1]);
    expect(lines.every((line) => line.failing === 0)).toBe(true);
  });

  it("refuses private addresses and pages without a feed", async () => {
    await expect(feeds.subscribeToFeed(userId, { url: "http://127.0.0.1/feed.xml" })).rejects.toThrow(/non-public|Private/);
    routes.set("/plain", () => ({ type: "text/html", body: "<html><body>No feed here</body></html>" }));
    await expect(feeds.subscribeToFeed(userId, { url: `${PUBLIC}/plain` })).rejects.toThrow(feeds.FeedNotFoundError);
  });

  it("imports and exports OPML", async () => {
    const opml = `<?xml version="1.0"?><opml version="2.0"><body><outline text="Folder">${Array.from({ length: 50 }, (_, index) => `<outline type="rss" text="Feed ${index}" xmlUrl="${PUBLIC}/feeds/${index}.xml" htmlUrl="${PUBLIC}/sites/${index}"/>`).join("")}</outline><outline text="Duplicate" xmlUrl="${PUBLIC}/feeds/0.xml"/></body></opml>`;
    const outlines = parse.parseOpml(opml)!;
    expect(outlines).toHaveLength(50);
    expect(await feeds.importOpmlSubscriptions(userId, outlines)).toEqual({ added: 50, skipped: 0 });
    expect(await feeds.importOpmlSubscriptions(userId, outlines.slice(0, 5))).toEqual({ added: 0, skipped: 5 });
    const exported = parse.buildOpml("Wallaby subscriptions", await db.feedSubscription.findMany({ where: { userId }, orderBy: { title: "asc" } }));
    expect(parse.parseOpml(exported)).toHaveLength(50);
    expect(exported).toContain(`xmlUrl="${PUBLIC}/feeds/7.xml"`);
  });
});

describe("feed parsing", () => {
  it("reads RSS 1.0, Atom, and autodiscovery links", () => {
    const rdf = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel rdf:about="https://example.com/"><title>RDF</title><link>https://example.com/</link></channel><item rdf:about="https://example.com/1"><title>One</title><link>https://example.com/1</link><dc:date>2026-12-01T00:00:00Z</dc:date></item></rdf:RDF>`;
    expect(parse.parseFeed(rdf, "https://example.com/rss")).toMatchObject({ title: "RDF", items: [{ id: "https://example.com/1", url: "https://example.com/1", title: "One" }] });
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><link rel="self" href="/atom"/><link href="/"/><entry><id>tag:x,1</id><title>Relative</title><link rel="alternate" type="text/html" href="/posts/1"/><published>2026-12-01T00:00:00Z</published><author><name>Ada</name></author></entry><entry><id>tag:x,2</id><title>No link</title></entry></feed>`;
    expect(parse.parseFeed(atom, "https://example.com/atom")).toEqual({ title: "Atom", siteUrl: "https://example.com/", items: [{ id: "tag:x,1", url: "https://example.com/posts/1", title: "Relative", publishedAt: new Date("2026-12-01T00:00:00Z"), authors: ["Ada"] }] });
    expect(parse.parseFeed("<html><body>Hi</body></html>", "https://example.com/")).toBeNull();
    expect(parse.discoverFeeds(`<link rel="alternate" type="application/atom+xml" href="/atom"><link rel="alternate" type="text/html" href="/fr"><link rel="stylesheet" href="/a.css">`, "https://example.com/blog/")).toEqual(["https://example.com/atom"]);
  });
});
