import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { FetchHttpError, type Content } from "@wallaby/extractor";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

// Each fetch answers with whatever the test sets here, in place of the network; an Error is thrown instead.
let next: Partial<Content> | Error = {};
vi.mock("@/lib/extractor", () => ({
  getExtractor: () => ({
    fetchContent: async (url: URL, supplied?: string) => {
      if (next instanceof Error && supplied === undefined) throw next;
      return {
        title: "Fetched title", html: supplied ?? "<p>The article.</p>", url: url.toString(), summary: "", language: null, date: null, authors: [],
        image: null, isNativeAd: false, nextPageUrl: null, status: 200, headers: {}, mimeType: "text/html", isNotParsed: false,
        ...(supplied === undefined && !(next instanceof Error) ? next : {}),
      };
    },
  }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
const originalMediaDirectory = process.env.WALLABY_MEDIA_DIR;
let directory: string;
let userId: string;
let dbModule: typeof import("./db");
let entries: typeof import("./entries");
let imports: typeof import("./import-queue");
let operations: typeof import("./cli-operations");
let unfetched: typeof import("./unfetched");

beforeAll(async () => {
  directory = join(".test-runs", `error-pages-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "error-pages.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  process.env.WALLABY_MEDIA_DIR = resolve(directory, "media");
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  dbModule = await import("./db");
  entries = await import("./entries");
  imports = await import("./import-queue");
  operations = await import("./cli-operations");
  unfetched = await import("./unfetched");
  userId = (await dbModule.db.user.create({ data: { username: `error-pages-${Date.now()}`, preference: { create: {} } } })).id;
}, 60_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (originalMediaDirectory === undefined) delete process.env.WALLABY_MEDIA_DIR;
  else process.env.WALLABY_MEDIA_DIR = originalMediaDirectory;
  if (directory) await rm(directory, { recursive: true, force: true });
});

const address = () => `https://93.184.216.34/${randomUUID()}`;
const stored = (url: string) => dbModule.db.entry.count({ where: { userId, givenUrl: url } });

describe("saving a page that answers with an HTTP error", () => {
  it("refuses every error status, even when the error page parses as an article", async () => {
    for (const status of [400, 401, 403, 404, 410, 429, 500, 503]) {
      const url = address();
      next = { status, title: "Page not found", html: "<p>Sorry, we could not find that page.</p>" };
      const saving = entries.createEntryWithResult(userId, { url });
      await expect(saving).rejects.toBeInstanceOf(entries.PageUnavailableError);
      await expect(saving).rejects.toThrow(new RegExp(`HTTP ${status}`));
      expect(await stored(url)).toBe(0);
    }
  });

  it("refuses a page every identity and the archive were refused", async () => {
    const url = address();
    next = new FetchHttpError(403, url);
    await expect(entries.createEntryWithResult(userId, { url })).rejects.toMatchObject({ name: "PageUnavailableError", status: 403 });
    expect(await stored(url)).toBe(0);
  });

  it("still saves the reader's own copy, a readable page, and a network failure to retry", async () => {
    next = { status: 404 };
    const supplied = address();
    expect((await entries.createEntryWithResult(userId, { url: supplied, content: "<article><p>The reader's copy.</p></article>" })).created).toBe(true);
    // Without a lang tag, Chinese text is still known as Chinese, so it gets the Chinese voice.
    const chinese = await entries.createEntryWithResult(userId, { url: address(), content: "<article><p>袋鼠是澳大利亚最有名的动物之一，它们用强壮的后腿跳跃。</p></article>" });
    expect(chinese.entry.language).toBe("zh");

    next = {};
    const readable = address();
    expect((await entries.createEntryWithResult(userId, { url: readable })).entry.httpStatus).toBe(200);

    next = new Error("connect ETIMEDOUT");
    const unreachable = address();
    const saved = await entries.createEntryWithResult(userId, { url: unreachable });
    expect(saved.entry).toMatchObject({ isNotParsed: true, extractionError: "connect ETIMEDOUT" });
  });

  it("keeps the link a reader saved when the site refuses or fails for now, and fetches it again later", async () => {
    for (const status of [403, 429, 503]) {
      const url = address();
      next = { status, title: "Just a moment", html: "<p>Checking your browser</p>" };
      const saved = await entries.createEntryWithResult(userId, { url, keepUnfetched: true });
      expect(saved.entry).toMatchObject({ isNotParsed: true, content: "", httpStatus: status });
      expect(saved.entry.extractionError).toMatch(new RegExp(`HTTP ${status}.*The link is saved`));
    }
    const gone = address();
    next = { status: 404 };
    await expect(entries.createEntryWithResult(userId, { url: gone, keepUnfetched: true })).rejects.toBeInstanceOf(entries.PageUnavailableError);
    expect(await stored(gone)).toBe(0);

    // An hour later the failing site answers; the refused one is left for the reader.
    const hourAgo = new Date(Date.now() - 61 * 60_000);
    await dbModule.db.entry.updateMany({ where: { userId, content: "" }, data: { updatedAt: hourAgo } });
    next = {};
    const result = await unfetched.retryUnfetchedEntries();
    expect(result.fetched).toBeGreaterThanOrEqual(2);
    expect(await dbModule.db.entry.count({ where: { userId, content: "", httpStatus: { in: [429, 503] } } })).toBe(0);
    expect(await dbModule.db.entry.count({ where: { userId, content: "", httpStatus: 403 } })).toBe(1);
  });

  it("saves the same article once, with or without tracking parameters", async () => {
    next = {};
    const url = address();
    expect((await entries.createEntryWithResult(userId, { url: `${url}?utm_source=share&fbclid=x#comments` })).created).toBe(true);
    expect((await entries.createEntryWithResult(userId, { url })).created).toBe(false);
    expect(await stored(url)).toBe(1);
  });

  it("separates pages that are gone from errors worth retrying", () => {
    expect(new entries.PageUnavailableError(404).transient).toBe(false);
    expect(new entries.PageUnavailableError(403).transient).toBe(false);
    expect(new entries.PageUnavailableError(429).transient).toBe(true);
    expect(new entries.PageUnavailableError(503).transient).toBe(true);
  });
});

describe("importing a page that answers with an HTTP error", () => {
  const item = (url: string) => ({ url, tags: [], archived: false, starred: false, publishedBy: [], annotations: [] });

  it("fails a removed page at once and keeps a failing server for a later attempt", async () => {
    const gone = address();
    next = { status: 404 };
    const goneJob = await imports.enqueueNormalizedImport(userId, "wallabag", [item(gone)]);
    await imports.processImportJob(goneJob.id);
    const goneItem = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: goneJob.id } });
    expect(goneItem).toMatchObject({ status: "failed", entryId: null });
    expect(goneItem.error).toMatch(/HTTP 404/);

    const failing = address();
    next = { status: 503 };
    const failingJob = await imports.enqueueNormalizedImport(userId, "wallabag", [item(failing)]);
    await imports.processImportJob(failingJob.id);
    expect(await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: failingJob.id } })).toMatchObject({ status: "pending", entryId: null });
    expect(await stored(gone) + await stored(failing)).toBe(0);
  });
});

describe("removing error pages saved before they were refused", () => {
  it("lists them by default and deletes only them with --write", async () => {
    const errorPage = await dbModule.db.entry.create({ data: { userId, title: "404 Not Found", url: address(), givenUrl: address(), urlHash: randomUUID(), content: "<p>Not found</p>", httpStatus: 404 } });
    const article = await dbModule.db.entry.create({ data: { userId, title: "An article", url: address(), givenUrl: address(), urlHash: randomUUID(), content: "<p>Kept</p>", httpStatus: 200 } });

    const listed = await operations.removeErrorPageEntries({ userId });
    expect(listed).toMatchObject({ found: 1, deleted: 0, entries: [{ id: errorPage.id, status: 404, title: "404 Not Found" }] });
    expect(await dbModule.db.entry.count({ where: { id: errorPage.id } })).toBe(1);

    expect(await operations.removeErrorPageEntries({ userId, write: true })).toMatchObject({ found: 1, deleted: 1 });
    expect(await dbModule.db.entry.count({ where: { id: { in: [errorPage.id, article.id] } } })).toBe(1);
    expect(await dbModule.db.entry.count({ where: { id: article.id } })).toBe(1);
  });
});
