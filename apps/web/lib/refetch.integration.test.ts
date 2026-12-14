import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { Content } from "@wallaby/extractor";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

const execute = promisify(execFile);
vi.setConfig({ testTimeout: 30_000 });

// Each refetch answers with whatever the test sets here, in place of the network.
let next: Partial<Content> = {};
vi.mock("@/lib/extractor", () => ({
  getExtractor: () => ({
    fetchContent: async (url: URL) => ({
      title: "Fetched title", html: "<p>Fetched again.</p>", url: url.toString(), summary: "", language: null, date: null, authors: [],
      image: null, isNativeAd: false, nextPageUrl: null, status: 200, headers: {}, mimeType: "text/html", isNotParsed: false, ...next,
    }),
  }),
}));

const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let userId: string;
let dbModule: typeof import("./db");
let entries: typeof import("./entries");

beforeAll(async () => {
  directory = join(".test-runs", `refetch-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const databaseUrl = `file:${resolve(directory, "refetch.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], { cwd: webRoot, env: { ...process.env, DATABASE_URL: databaseUrl } });
  dbModule = await import("./db");
  entries = await import("./entries");
  userId = (await dbModule.db.user.create({ data: { username: `refetch-${Date.now()}`, preference: { create: {} } } })).id;
}, 60_000);

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function savedEntry(data: { isNotParsed?: boolean; snapshotUrl?: string } = {}) {
  const url = `https://93.184.216.34/${randomUUID()}`;
  return dbModule.db.entry.create({ data: { userId, title: "Saved", url, givenUrl: url, urlHash: randomUUID(), content: "<p>The copy the reader saved.</p>", ...data } });
}

async function contentOf(id: string) {
  return (await dbModule.db.entry.findUniqueOrThrow({ where: { id } })).content;
}

describe("refetching a saved entry", () => {
  it("keeps a readable copy when the site now refuses, removes, or garbles the page", async () => {
    for (const answer of [{ status: 403, isNotParsed: false }, { status: 404, isNotParsed: false }, { status: 200, isNotParsed: true, html: "Unable to retrieve a readable version" }]) {
      const entry = await savedEntry();
      next = answer;
      await expect(entries.reloadEntry(userId, entry.id)).rejects.toBeInstanceOf(entries.SavedCopyKeptError);
      expect(await contentOf(entry.id)).toBe("<p>The copy the reader saved.</p>");
    }
  });

  it("keeps a copy from the site itself rather than an archived capture that may be older", async () => {
    const entry = await savedEntry();
    next = { archive: { url: "https://web.archive.org/web/20200101000000id_/https://93.184.216.34/story", capturedAt: "2020-01-01T00:00:00.000Z", reason: "refused" } };
    await expect(entries.reloadEntry(userId, entry.id)).rejects.toThrow(/archive's copy may be older/);
    expect(await contentOf(entry.id)).toBe("<p>The copy the reader saved.</p>");
  });

  it("keeps a video's transcript when YouTube sends none this time, and records the video", async () => {
    const entry = await dbModule.db.entry.create({ data: { userId, title: "Tides", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", givenUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", urlHash: randomUUID(), content: '<div class="transcript-time"><a href="#">0:00</a></div>\n<p>The moon pulls.</p>' } });
    next = { html: "<p><em>YouTube didn’t let this server read the video’s page.</em></p>", video: { id: "dQw4w9WgXcQ", seconds: null, transcript: false } };
    await expect(entries.reloadEntry(userId, entry.id)).rejects.toThrow(/didn't send the transcript/);
    expect(await contentOf(entry.id)).toContain("The moon pulls.");
    next = { html: '<div class="transcript-time"><a href="#">0:00</a></div>\n<p>The moon pulls on the oceans.</p>', video: { id: "dQw4w9WgXcQ", seconds: 754, transcript: true } };
    await entries.reloadEntry(userId, entry.id);
    const reloaded = await dbModule.db.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(reloaded).toMatchObject({ videoId: "dQw4w9WgXcQ", videoSeconds: 754 });
    expect(reloaded.content).toContain("The moon pulls on the oceans.");
    next = {};
  });

  it("replaces the copy with a readable fetch, and an archived or failed copy with anything better", async () => {
    next = {};
    const readable = await savedEntry();
    await entries.reloadEntry(userId, readable.id);
    expect(await contentOf(readable.id)).toBe("<p>Fetched again.</p>");

    const archived = await savedEntry({ snapshotUrl: "https://web.archive.org/web/20200101000000id_/https://93.184.216.34/old" });
    next = { archive: { url: "https://web.archive.org/web/20260101000000id_/https://93.184.216.34/old", capturedAt: "2026-01-01T00:00:00.000Z", reason: "refused" } };
    await entries.reloadEntry(userId, archived.id);
    expect((await dbModule.db.entry.findUniqueOrThrow({ where: { id: archived.id } })).snapshotAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");

    const failed = await savedEntry({ isNotParsed: true });
    next = { status: 200, isNotParsed: true, html: "Unable to retrieve a readable version" };
    await entries.reloadEntry(userId, failed.id);
    expect(await contentOf(failed.id)).toBe("Unable to retrieve a readable version");
  });

  it("never stores an error page, even in place of a copy that failed", async () => {
    const failed = await savedEntry({ isNotParsed: true });
    next = { status: 404, isNotParsed: false, title: "Page not found", html: "<p>Sorry, that page is gone.</p>" };
    await expect(entries.reloadEntry(userId, failed.id)).rejects.toBeInstanceOf(entries.PageUnavailableError);
    expect(await contentOf(failed.id)).toBe("<p>The copy the reader saved.</p>");
  });
});
