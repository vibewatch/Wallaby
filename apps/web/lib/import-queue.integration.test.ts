import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { workspacePath } from "@/lib/workspace-path";

// Prisma reads prisma/schema.prisma from the web app, whichever directory the test runner started in.
const webRoot = new URL("..", import.meta.url).pathname;

import type { NormalizedImportEntry } from "./importers";

const execute = promisify(execFile);
// SQLite-backed queue scenarios run several real claims each; leave headroom when the full suite saturates the CPU.
vi.setConfig({ testTimeout: 30_000 });
const originalDatabaseUrl = process.env.DATABASE_URL;
let directory: string;
let databaseUrl: string;
let userId: string;
let queue: typeof import("./import-queue");
let dbModule: typeof import("./db");
let cli: typeof import("./cli-operations");

beforeAll(async () => {
  directory = join(".test-runs", `import-queue-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  databaseUrl = `file:${resolve(directory, "queue.db")}`;
  process.env.DATABASE_URL = databaseUrl;
  await execute(workspacePath("node_modules", ".bin", "prisma"), ["migrate", "deploy"], {
    cwd: webRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  dbModule = await import("./db");
  queue = await import("./import-queue");
  cli = await import("./cli-operations");
  const user = await dbModule.db.user.create({ data: { username: `queue-${Date.now()}`, preference: { create: {} } } });
  userId = user.id;
}, 30_000);

beforeEach(() => {
  vi.stubEnv("WALLABY_MEDIA_DIR", resolve(directory, "media"));
  vi.stubGlobal("fetch", async () => new Response("<article><p>Isolated import fixture.</p></article>", { headers: { "content-type": "text/html" } }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await dbModule?.db.instanceConfiguration.updateMany({ where: { id: "default" }, data: { downloadImagesEnabled: false, imageMaxCount: 30 } });
  await dbModule?.db.taggingRule.deleteMany({ where: { userId } });
});

afterAll(async () => {
  await dbModule?.db.$disconnect();
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe("operator command operations", () => {
  it("applies CLI flags before a concurrent worker can import the file", async () => {
    const fetch = vi.fn(async () => new Response("<article><p>Fetched content.</p></article>", { headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", fetch);
    const create = dbModule.db.importJob.create.bind(dbModule.db.importJob);
    vi.spyOn(dbModule.db.importJob, "create").mockImplementationOnce((async (args) => {
      const job = await create(args);
      await queue.processImportJob(job.id, { workerId: "cli-observer" });
      return job;
    }) as typeof dbModule.db.importJob.create);
    const url = `https://93.184.216.34/cli-publication-${randomUUID()}`;

    const result = await cli.importLibrary({
      userId,
      source: "wallabag",
      filename: "cli.json",
      contents: JSON.stringify([{ url, title: "CLI flags" }]),
      markAsRead: true,
      noFetch: true,
    });

    expect(result).toMatchObject({ status: "completed", imported: 1 });
    expect(await dbModule.db.entry.findUnique({ where: { userId_urlHash: { userId, urlHash: createUrlHash(url) } }, select: { archived: true } }))
      .toEqual({ archived: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts the import page's source names and synchronously processes a marked-read file", async () => {
    expect(cli.cliImporterSource("wallabag")).toBe("wallabag");
    expect(cli.cliImporterSource(" Pocket ")).toBe("pocket");
    expect(() => cli.cliImporterSource("v2")).toThrow(/Choose one of: auto, wallaby, wallabag/);
    const url = `https://example.com/cli-import-${Date.now()}`;
    const result = await cli.importLibrary({
      userId,
      source: "wallabag",
      filename: "cli.json",
      contents: JSON.stringify([{ url, title: "CLI import" }]),
      markAsRead: true,
      noFetch: true,
    });
    expect(result).toMatchObject({ status: "completed", imported: 1 });
    expect(await dbModule.db.entry.findUnique({ where: { userId_urlHash: { userId, urlHash: createUrlHash(url) } }, select: { archived: true } }))
      .toEqual({ archived: true });
  });

  it("imports a Pocket HTML export from the CLI without losing state, dates, or tags", async () => {
    const baseUrl = `https://example.com/pocket-cli-${randomUUID()}`;
    const result = await cli.importLibrary({
      userId,
      source: cli.cliImporterSource("pocket"),
      filename: "pocket.html",
      contents: `<!DOCTYPE html><html><head><title>Pocket Export</title></head><body>
        <h1>Unread</h1><ul><li><a href="${baseUrl}/unread" time_added="1700000000" tags="research">Unread from Pocket</a></li></ul>
        <h1>Read Archive</h1><ul><li><a href="${baseUrl}/archived" time_added="1700000010" tags="reference">Archived from Pocket</a></li></ul>
      </body></html>`,
      noFetch: true,
    });

    expect(result).toMatchObject({ status: "completed", total: 2, imported: 2, skipped: 0, failed: 0 });
    const { entries: exported } = JSON.parse(await cli.exportLibrary(userId)) as { entries: { url: string }[] };
    expect(exported.find(({ url }) => url === `${baseUrl}/unread`)).toMatchObject({
      title: "Unread from Pocket", archived: false, createdAt: "2023-11-14T22:13:20.000Z", tags: ["research"],
    });
    expect(exported.find(({ url }) => url === `${baseUrl}/archived`)).toMatchObject({
      title: "Archived from Pocket", archived: true, createdAt: "2023-11-14T22:13:30.000Z", tags: ["reference"],
    });
  });

  it("exports through the production serializer and filters reload candidates", async () => {
    const url = `https://example.com/cli-export-${Date.now()}`;
    const imported = await cli.importSingleUrl({ userId, url, tags: "command,portable" });
    await dbModule.db.entry.update({ where: { id: imported.entry.id }, data: { isNotParsed: true } });
    const { entries: exported } = JSON.parse(await cli.exportLibrary(userId)) as { entries: { id: string; tags: string[] }[] };
    expect(exported.find((entry) => entry.id === imported.entry.id)?.tags.sort()).toEqual(["command", "portable"]);

    const visited: string[] = [];
    const reloaded = await cli.reloadLibraries({ userId, onlyNotParsed: true, reloader: async (_owner, entryId) => { visited.push(entryId); } });
    expect(reloaded.reloaded).toBe(visited.length);
    expect(visited).toContain(imported.entry.id);
  });

  it("merges trailing-slash duplicates without losing annotations or tags", async () => {
    const suffix = Date.now();
    const first = await cli.importSingleUrl({ userId, url: `https://duplicate.example/story-${suffix}`, tags: "first" });
    const second = await cli.importSingleUrl({ userId, url: `https://duplicate.example/story-${suffix}/`, tags: "second", markAsRead: true });
    await dbModule.db.annotation.create({ data: { userId, entryId: second.entry.id, text: "Move me", quote: "", ranges: [] } });

    const result = await cli.cleanDuplicateEntries(userId);
    expect(result.duplicates).toBeGreaterThanOrEqual(1);
    const survivors = await dbModule.db.entry.findMany({
      where: { id: { in: [first.entry.id, second.entry.id] } },
      include: { tags: true, annotations: true },
    });
    expect(survivors).toHaveLength(1);
    expect(survivors[0]).toMatchObject({ archived: true, annotations: [{ text: "Move me" }] });
    expect(survivors[0].tags.map((tag) => tag.label).sort()).toEqual(["first", "second"]);
  });

  it("keeps normal saves and image quotas stable across repeated finalization", async () => {
    const red = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#dd3333" } }).png().toBuffer();
    const blue = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#3333dd" } }).png().toBuffer();
    const fetch = vi.fn(async (input: string | URL | Request) => new Response(new Uint8Array(String(input).endsWith("/red.png") ? red : blue), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetch);
    await dbModule.db.instanceConfiguration.upsert({
      where: { id: "default" },
      create: { id: "default", downloadImagesEnabled: true, imageMaxCount: 1 },
      update: { downloadImagesEnabled: true, imageMaxCount: 1 },
    });
    await dbModule.db.taggingRule.create({ data: { userId, rule: 'title = "Normal image finalization"', tags: ["normal-save"] } });
    const input = normalized(`https://93.184.216.34/normal-images-${randomUUID()}`, "Normal image finalization");
    input.content = '<p>Normal save.</p><img src="https://93.184.216.34/red.png"><img src="https://93.184.216.34/blue.png">';
    const { createEntryWithResult, finalizeEntryCreation } = await import("./entries");
    const created = await createEntryWithResult(userId, input);
    const initial = await dbModule.db.entry.findUniqueOrThrow({ where: { id: created.entry.id }, include: { images: true, tags: true } });
    expect(initial.images).toHaveLength(1);
    expect(initial.tags.map(({ label }) => label)).toEqual(["normal-save"]);
    expect(initial.content).toContain("https://93.184.216.34/blue.png");

    fetch.mockClear();
    await finalizeEntryCreation(userId, created.entry.id);
    const repeated = await dbModule.db.entry.findUniqueOrThrow({ where: { id: created.entry.id }, include: { images: true, tags: true } });
    expect(repeated.images).toEqual(initial.images);
    expect(repeated.tags).toEqual(initial.tags);
    expect(repeated.content).toBe(initial.content);
    expect(await readdir(resolve(directory, "media", userId, created.entry.id))).toEqual([basename(initial.images[0].relativePath)]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("durable import queue", () => {
  it("hands a long import back after one claim's share of items, without using an attempt", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", Array.from({ length: 5 }, (_, index) =>
      normalized(`https://example.com/slice-${randomUUID()}-${index}`, `Slice ${index}`)));

    expect(await queue.processImportJob(job.id, { itemLimit: 2 })).toMatchObject({ status: "pending", imported: 2, total: 5 });
    const handedBack = await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(handedBack).toMatchObject({ status: "pending", attempts: 0, workerId: null, lockedAt: null });
    expect(handedBack.availableAt.getTime()).toBeLessThanOrEqual(Date.now());

    expect(await queue.processImportJob(job.id, { itemLimit: 2 })).toMatchObject({ status: "pending", imported: 4 });
    expect(await queue.processImportJob(job.id, { itemLimit: 2 })).toMatchObject({ status: "completed", imported: 5 });
  });

  it("lets other jobs take a turn between a long import's claims", async () => {
    const long = await queue.enqueueNormalizedImport(userId, "wallabag", Array.from({ length: 3 }, (_, index) =>
      normalized(`https://example.com/turns-${randomUUID()}-${index}`, `Long ${index}`)));
    const short = await queue.enqueueNormalizedImport(userId, "feed", [normalized(`https://example.com/turns-short-${randomUUID()}`, "Short")]);
    await dbModule.db.importJob.updateMany({ where: { status: "pending", id: { notIn: [long.id, short.id] } }, data: { status: "failed" } });
    await dbModule.db.importJob.update({ where: { id: long.id }, data: { availableAt: new Date(Date.now() - 60_000) } });

    const claims: string[] = [];
    const findFirst = dbModule.db.importJob.findFirst.bind(dbModule.db.importJob);
    vi.spyOn(dbModule.db.importJob, "findFirst").mockImplementation((async (args: Parameters<typeof findFirst>[0]) => {
      const found = await findFirst(args);
      if (found && (args?.where as { status?: string } | undefined)?.status === "processing") claims.push(found.id);
      return found;
    }) as typeof dbModule.db.importJob.findFirst);
    await queue.runImportWorker({ once: true, maxJobs: 3, itemLimit: 2 });

    expect(claims).toEqual([long.id, short.id, long.id]);
    expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: long.id } })).toMatchObject({ status: "completed", imported: 3, attempts: 1 });
  });

  it("stops taking items when the worker shuts down, and gives the attempt back", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", async () => {
      controller.abort();
      return new Response("<article><p>Fetched during shutdown.</p></article>", { headers: { "content-type": "text/html" } });
    });
    const entries = Array.from({ length: 8 }, (_, index) => ({ ...normalized(`https://93.184.216.34/shutdown-${randomUUID()}-${index}`, `Shutdown ${index}`), content: undefined }));
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", entries);

    const result = await queue.processImportJob(job.id, { signal: controller.signal });

    expect(result).toMatchObject({ status: "pending" });
    expect(result!.imported).toBeLessThan(8);
    expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "pending", attempts: 0, workerId: null });
    expect(await dbModule.db.importJobItem.count({ where: { jobId: job.id, status: "processing" } })).toBe(0);
    expect(await queue.processImportJob(job.id)).toMatchObject({ status: "completed", imported: 8 });
  });

  it("counts the article pages it fetches by outcome, and the jobs it finishes", async () => {
    const { jobsFinished, pageFetches } = await import("./metrics");
    const before = { ok: pageFetches.get({ outcome: "ok" }), failed: pageFetches.get({ outcome: "failed" }), jobs: jobsFinished.get({ kind: "import", outcome: "succeeded" }) };
    vi.stubGlobal("fetch", async (input: string | URL) => String(input).includes("/gone-")
      ? new Response("Not found", { status: 404, headers: { "content-type": "text/html" } })
      : new Response("<article><p>Fetched for the counter.</p></article>", { headers: { "content-type": "text/html" } }));
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [
      { ...normalized(`https://93.184.216.34/counted-${randomUUID()}`, "Counted"), content: undefined },
      { ...normalized(`https://93.184.216.34/gone-${randomUUID()}`, "Gone"), content: undefined },
    ]);

    expect(await queue.processImportJob(job.id)).toMatchObject({ status: "completed", imported: 1, failed: 1 });
    expect(pageFetches.get({ outcome: "ok" }) - before.ok).toBe(1);
    expect(pageFetches.get({ outcome: "failed" }) - before.failed).toBe(1);
    expect(jobsFinished.get({ kind: "import", outcome: "succeeded" }) - before.jobs).toBe(1);
  });

  it("puts a job first in the queue for Run now, without running it in the request", async () => {
    const waiting = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(`https://example.com/waiting-${randomUUID()}`, "Waiting")]);
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(`https://example.com/run-now-${randomUUID()}`, "Run now")]);
    const later = new Date(Date.now() + 60 * 60_000);
    await dbModule.db.importJob.update({ where: { id: job.id }, data: { availableAt: later } });
    await dbModule.db.importJobItem.updateMany({ where: { jobId: job.id }, data: { availableAt: later } });

    expect(await queue.expediteImportJob("someone-else", job.id)).toBe(false);
    expect(await queue.expediteImportJob(userId, job.id)).toBe(true);

    const [first, expedited, otherWaiting] = await Promise.all([
      dbModule.db.importJob.findFirstOrThrow({ where: { status: "pending" }, orderBy: [{ availableAt: "asc" }, { createdAt: "asc" }] }),
      dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id }, include: { items: true } }),
      dbModule.db.importJob.findUniqueOrThrow({ where: { id: waiting.id } }),
    ]);
    expect(first.id).toBe(job.id);
    expect(expedited).toMatchObject({ status: "pending", imported: 0 });
    expect(expedited.items[0].availableAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(otherWaiting.status).toBe("pending");
  });

  it("publishes items atomically with a job that another worker immediately claims", async () => {
    const create = dbModule.db.importJob.create.bind(dbModule.db.importJob);
    let processed: Awaited<ReturnType<typeof queue.processImportJob>>;
    vi.spyOn(dbModule.db.importJob, "create").mockImplementationOnce((async (args) => {
      const job = await create(args);
      processed = await queue.processImportJob(job.id, { workerId: "publication-observer" });
      return job;
    }) as typeof dbModule.db.importJob.create);

    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [
      normalized(`https://example.com/publication-${randomUUID()}`, "Published atomically"),
    ]);

    expect(processed!).toMatchObject({ id: job.id, status: "completed", imported: 1, total: 1 });
    expect(await queue.processImportJob(job.id)).toBeNull();
  });

  it("never stores imported HTML unsanitized when extraction cannot process it", async () => {
    // Deep nesting exhausts the parser's stack, so the cleanup that normally sanitizes saved HTML fails.
    const depth = 6_000;
    const entry = normalized(`https://93.184.216.34/nested-${randomUUID()}`, "Nested import");
    entry.content = `${"<div>".repeat(depth)}<p>Readable words</p><img src="x" onerror="alert(document.domain)">${"</div>".repeat(depth)}`;
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);

    expect(await queue.processImportJob(job.id)).toMatchObject({ status: "completed", imported: 1 });
    const saved = await dbModule.db.entry.findUniqueOrThrow({ where: { userId_urlHash: { userId, urlHash: createUrlHash(entry.url) } } });
    expect(saved.content).not.toMatch(/<img|onerror=/i);
    expect(saved.content).toContain("Readable words");
    expect(saved.isNotParsed).toBe(true);
  }, 120_000);

  it("persists pending work for another process and safely handles concurrent duplicates", async () => {
    const url = `https://example.com/durable-${Date.now()}`;
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(url, "First"), normalized(url, "Duplicate")]);
    const independent = new PrismaClient({ datasourceUrl: databaseUrl });
    const persisted = await independent.importJob.findUnique({ where: { id: job.id }, include: { items: true } });
    await independent.$disconnect();

    expect(persisted).toMatchObject({ status: "pending", total: 2 });
    expect(persisted?.items).toHaveLength(2);
    const result = await queue.processImportJob(job.id, { workerId: "integration-worker" });
    expect(result).toMatchObject({ status: "completed", total: 2, imported: 1, skipped: 1, failed: 0 });
    expect(await dbModule.db.entry.count({ where: { userId, givenUrl: url } })).toBe(1);
  });

  it("reclaims stale locks and records its replacement worker", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(`https://example.com/stale-${Date.now()}`, "Stale")]);
    const oldTime = new Date("2030-01-01T00:00:00.000Z");
    await dbModule.db.importJob.update({
      where: { id: job.id },
      data: { status: "processing", attempts: 1, workerId: "dead-worker", lockedAt: oldTime, heartbeatAt: oldTime },
    });
    const result = await queue.processImportJob(job.id, { workerId: "replacement-worker", now: new Date("2030-01-01T00:10:00.000Z") });
    expect(result).toMatchObject({ status: "completed", imported: 1 });
    const completed = await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(completed.attempts).toBe(2);
    expect(completed.workerId).toBeNull();
    expect(completed.completedAt?.toISOString()).toBe("2030-01-01T00:10:00.000Z");
  });

  it("replays a partially completed item without duplicating imported annotations", async () => {
    const entry = normalized(`https://example.com/annotation-${Date.now()}`, "Annotated");
    entry.annotations = [{ text: "Durable note", quote: "Offline", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await queue.processImportJob(job.id);
    const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
    expect(await dbModule.db.annotation.count({ where: { entryId: item.entryId! } })).toBe(1);

    await dbModule.db.$transaction([
      dbModule.db.importJob.update({ where: { id: job.id }, data: { status: "pending", completedAt: null, availableAt: new Date(0) } }),
      dbModule.db.importJobItem.update({ where: { id: item.id }, data: { status: "pending", attempts: 0, availableAt: new Date(0) } }),
    ]);
    await queue.processImportJob(job.id);
    expect(await dbModule.db.annotation.count({ where: { entryId: item.entryId! } })).toBe(1);
  });

  it("retries an annotation write failure without skipping the newly imported entry", async () => {
    const entry = normalized(`https://example.com/annotation-retry-${randomUUID()}`, "Retry notes");
    entry.annotations = [{ text: "Retry this imported note", quote: "Offline", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await dbModule.db.$executeRawUnsafe(`CREATE TRIGGER fail_import_annotation BEFORE INSERT ON "Annotation"
      WHEN NEW.text = 'Retry this imported note' BEGIN SELECT RAISE(FAIL, 'annotation storage unavailable'); END`);

    try {
      expect(await queue.processImportJob(job.id, { now: new Date("2030-03-01T00:00:00Z") }))
        .toMatchObject({ status: "pending", imported: 0, skipped: 0 });
    } finally {
      await dbModule.db.$executeRawUnsafe('DROP TRIGGER fail_import_annotation');
    }

    expect(await queue.processImportJob(job.id, { now: new Date("2030-03-01T00:01:00Z") }))
      .toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
    const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
    expect(await dbModule.db.annotation.findMany({ where: { entryId: item.entryId! }, select: { text: true } }))
      .toEqual([{ text: "Retry this imported note" }]);
  });

  it("never commits a created entry without its durable import-item link", async () => {
    const entry = normalized(`https://example.com/link-retry-${randomUUID()}`, "Durable creation");
    entry.annotations = [{ text: "Survive creation interruption", quote: "Offline", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await dbModule.db.$executeRawUnsafe(`CREATE TRIGGER fail_import_link BEFORE UPDATE OF "entryId" ON "ImportJobItem"
      WHEN NEW.entryId IS NOT NULL AND OLD.entryId IS NULL BEGIN SELECT RAISE(FAIL, 'item link unavailable'); END`);

    try {
      expect(await queue.processImportJob(job.id, { now: new Date("2030-03-02T00:00:00Z") }))
        .toMatchObject({ status: "pending", imported: 0, skipped: 0 });
      expect(await dbModule.db.entry.count({ where: { userId, givenUrl: entry.url } })).toBe(0);
    } finally {
      await dbModule.db.$executeRawUnsafe('DROP TRIGGER fail_import_link');
    }

    expect(await queue.processImportJob(job.id, { now: new Date("2030-03-02T00:01:00Z") }))
      .toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
    const saved = await dbModule.db.entry.findUniqueOrThrow({
      where: { userId_urlHash: { userId, urlHash: createUrlHash(entry.url) } },
      include: { annotations: true },
    });
    expect(saved.annotations.map(({ text }) => text)).toEqual(["Survive creation interruption"]);
  });

  it("bounds malformed-item retries and reaches a terminal failed state", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(`https://example.com/bad-${Date.now()}`, "Bad")]);
    await dbModule.db.importJobItem.updateMany({ where: { jobId: job.id }, data: { payload: { url: "https://example.com/bad-payload" } } });

    for (const instant of ["2030-02-01T00:00:00Z", "2030-02-01T00:01:00Z", "2030-02-01T00:02:00Z"]) {
      await queue.processImportJob(job.id, { now: new Date(instant) });
    }
    const [failedJob, failedItem] = await Promise.all([
      dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } }),
      dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }),
    ]);
    expect(failedJob).toMatchObject({ status: "failed", failed: 1 });
    expect(failedItem).toMatchObject({ status: "failed", attempts: 3, error: "Import item collections are invalid" });
  });

  it("fails an unsaveable URL on its first attempt instead of retrying it", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [normalized(`ftp://files.example/${randomUUID()}`, "Not a web page")]);

    await queue.processImportJob(job.id, { now: new Date("2030-02-02T00:00:00Z") });
    const [failedJob, failedItem] = await Promise.all([
      dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } }),
      dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }),
    ]);
    expect(failedJob).toMatchObject({ status: "failed", failed: 1 });
    expect(failedItem).toMatchObject({ status: "failed", attempts: 1, error: "Only web addresses can be saved, not ftp: links." });
  });

  it("terminates a fifth job attempt even when an item still has retries left", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [
      normalized(`https://example.com/fifth-attempt-${randomUUID()}`, "Final attempt"),
    ]);
    await dbModule.db.importJob.update({ where: { id: job.id }, data: { attempts: 4 } });
    await dbModule.db.importJobItem.updateMany({ where: { jobId: job.id }, data: { payload: { url: "https://example.com/incomplete" } } });

    expect(await queue.processImportJob(job.id, { now: new Date("2030-04-01T00:00:00Z") }))
      .toMatchObject({ status: "failed", failed: 1, imported: 0 });
    expect(await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }))
      .toMatchObject({ status: "failed", attempts: 1, workerId: null, lockedAt: null });
    expect(await queue.processImportJob(job.id, { now: new Date("2030-04-01T00:01:00Z") })).toBeNull();
  });

  it.each(["pending", "processing"])("recovers an already exhausted %s job into a terminal state", async (status) => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [
      normalized(`https://example.com/exhausted-${randomUUID()}`, "Exhausted claim"),
    ]);
    await dbModule.db.importJob.update({
      where: { id: job.id },
      data: { attempts: 5, status, lockedAt: status === "processing" ? new Date("2030-04-02T00:00:00Z") : null, workerId: "departed-worker" },
    });
    await dbModule.db.importJobItem.updateMany({ where: { jobId: job.id }, data: { status, workerId: "departed-worker" } });

    await queue.processImportJob(job.id, { now: new Date("2030-04-02T00:10:00Z") });

    expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: "failed", failed: 1, attempts: 5, workerId: null, lockedAt: null, completedAt: new Date("2030-04-02T00:10:00Z") });
    expect(await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }))
      .toMatchObject({ status: "failed", workerId: null, lockedAt: null });
  });

  it("does not exceed an item's retry budget when recovering a crashed worker", async () => {
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [
      normalized(`https://example.com/exhausted-item-${randomUUID()}`, "Exhausted item"),
    ]);
    await dbModule.db.importJob.update({
      where: { id: job.id },
      data: { attempts: 3, status: "processing", lockedAt: new Date("2030-04-03T00:00:00Z"), workerId: "crashed-worker" },
    });
    await dbModule.db.importJobItem.updateMany({
      where: { jobId: job.id },
      data: { attempts: 3, status: "processing", lockedAt: new Date("2030-04-03T00:00:00Z"), workerId: "crashed-worker" },
    });

    expect(await queue.processImportJob(job.id, { now: new Date("2030-04-03T00:10:00Z") }))
      .toMatchObject({ status: "failed", failed: 1, imported: 0 });
    expect(await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }))
      .toMatchObject({ status: "failed", attempts: 3, workerId: null, lockedAt: null });
  });

  it("renews an active lease while article extraction is still in flight", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2030-05-01T00:00:00Z"));
    const started = deferred<void>();
    const response = deferred<Response>();
    vi.stubGlobal("fetch", async () => {
      started.resolve();
      return response.promise;
    });
    const entry = normalized(`https://93.184.216.34/slow-import-${randomUUID()}`, "Slow article");
    delete entry.content;
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    const processing = queue.processImportJob(job.id, { workerId: "active-worker" });
    await started.promise;

    try {
      for (let minute = 0; minute < 6; minute += 1) {
        await vi.advanceTimersByTimeAsync(60_000);
        await vi.waitFor(async () => {
          const current = await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } });
          expect(current.heartbeatAt!.getTime()).toBeGreaterThan(new Date("2030-05-01T00:00:00Z").getTime() + minute * 60_000);
        }, { timeout: 10_000 });
      }
      expect(await queue.processImportJob(job.id, { workerId: "other-worker" })).toBeNull();
    } finally {
      response.resolve(new Response("<article><p>The slow article arrived.</p></article>", { headers: { "content-type": "text/html" } }));
      await processing;
    }

    expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } }))
      .toMatchObject({ status: "completed", attempts: 1, imported: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fences a replaced claim even when both invocations use the same worker label", async () => {
    const originalResponse = deferred<Response>();
    const replacementResponse = deferred<Response>();
    const fetch = vi.fn()
      .mockImplementationOnce(() => originalResponse.promise)
      .mockImplementationOnce(() => replacementResponse.promise);
    vi.stubGlobal("fetch", fetch);
    const entry = normalized(`https://93.184.216.34/replaced-${randomUUID()}`, "Claim ownership");
    delete entry.content;
    entry.annotations = [{ text: "Import exactly once", quote: "", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    const original = queue.processImportJob(job.id, { workerId: "reusable-label", now: new Date("2030-05-02T00:00:00Z") });
    let replacement: ReturnType<typeof queue.processImportJob> | undefined;

    try {
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 10_000 });
      const firstClaim = await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } });
      replacement = queue.processImportJob(job.id, { workerId: "reusable-label", now: new Date("2030-05-02T00:06:00Z") });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2), { timeout: 10_000 });
      const secondClaim = await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } });

      originalResponse.resolve(new Response("<article><p>Abandoned output.</p></article>", { headers: { "content-type": "text/html" } }));
      await original;

      expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } }))
        .toMatchObject({ status: "processing", attempts: 2, workerId: secondClaim.workerId, lockedAt: secondClaim.lockedAt });
      expect(secondClaim.workerId).not.toBe(firstClaim.workerId);
      expect(await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } }))
        .toMatchObject({ status: "processing", attempts: 2, workerId: secondClaim.workerId, entryId: null });
      expect(await dbModule.db.entry.count({ where: { userId, givenUrl: entry.url } })).toBe(0);

      replacementResponse.resolve(new Response("<article><p>Replacement output.</p></article>", { headers: { "content-type": "text/html" } }));
      expect(await replacement).toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
      const saved = await dbModule.db.entry.findUniqueOrThrow({
        where: { userId_urlHash: { userId, urlHash: createUrlHash(entry.url) } },
        include: { annotations: true },
      });
      expect(saved.content).toContain("Replacement output");
      expect(saved.annotations.map(({ text }) => text)).toEqual(["Import exactly once"]);
    } finally {
      originalResponse.resolve(new Response("<p>Released original request.</p>"));
      replacementResponse.resolve(new Response("<p>Released replacement request.</p>"));
      await Promise.allSettled([original, ...(replacement ? [replacement] : [])]);
    }
  });

  it("fences post-create image and tag publication after a replacement and refetch", async () => {
    const red = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#cc0000" } }).png().toBuffer();
    const blue = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#0000cc" } }).png().toBuffer();
    const delayedImage = deferred<Response>();
    let originalImageRequests = 0;
    const url = `https://93.184.216.34/post-create-${randomUUID()}`;
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      if (String(input).endsWith("/original.png")) {
        originalImageRequests += 1;
        if (originalImageRequests === 1) return delayedImage.promise;
        return new Response(new Uint8Array(blue), { headers: { "content-type": "image/png" } });
      }
      if (String(input).endsWith("/refetched.png")) return new Response(new Uint8Array(blue), { headers: { "content-type": "image/png" } });
      return new Response(`<html><head><title>Refetched winner</title></head><body><article><p>${"Newest refetch content. ".repeat(60)}</p><img src="https://93.184.216.34/refetched.png"></article></body></html>`, { headers: { "content-type": "text/html" } });
    });
    await dbModule.db.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default", downloadImagesEnabled: true }, update: { downloadImagesEnabled: true } });
    const entry = normalized(url, "Before image capture");
    entry.content = '<p>Old article content.</p><img src="https://93.184.216.34/original.png">';
    entry.annotations = [{ text: "Keep the recovered note", quote: "", ranges: [] }];
    await dbModule.db.taggingRule.create({ data: { userId, rule: `url = "${url}"`, tags: ["recovered-after-crash"] } });
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    const original = queue.processImportJob(job.id, { workerId: "image-worker", now: new Date("2030-05-04T00:00:00Z") });

    try {
      await vi.waitFor(() => expect(originalImageRequests).toBe(1), { timeout: 10_000 });
      const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
      expect(item.entryId).toBeTruthy();
      expect(await queue.processImportJob(job.id, { workerId: "image-worker", now: new Date("2030-05-04T00:06:00Z") }))
        .toMatchObject({ status: "completed", imported: 1, skipped: 0 });
      const recovered = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { tags: true, images: true } });
      expect(recovered.tags.map(({ label }) => label)).toEqual(["recovered-after-crash"]);
      expect(recovered.images).toHaveLength(1);
      const { reloadEntry } = await import("./entries");
      await reloadEntry(userId, item.entryId!);
      await dbModule.db.taggingRule.create({ data: { userId, rule: 'title = "Refetched winner"', tags: ["stale-worker-must-not-apply"] } });
      const current = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true, tags: true, annotations: true } });
      expect(current.images).toHaveLength(1);
      expect(current.content).toContain("Newest refetch content");
      const mediaRoot = resolve(directory, "media");
      const currentImageBytes = await readFile(resolve(mediaRoot, current.images[0].relativePath));

      delayedImage.resolve(new Response(new Uint8Array(red), { headers: { "content-type": "image/png" } }));
      await original;

      expect(await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true, tags: true, annotations: true } })).toEqual(current);
      expect(await readdir(resolve(mediaRoot, userId, item.entryId!))).toEqual([basename(current.images[0].relativePath)]);
      expect(await readFile(resolve(mediaRoot, current.images[0].relativePath))).toEqual(currentImageBytes);
      expect(await dbModule.db.importJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "completed", imported: 1, attempts: 2 });
    } finally {
      delayedImage.resolve(new Response(new Uint8Array(red), { headers: { "content-type": "image/png" } }));
      await original;
    }
  });

  it("recovers mandatory tagging without losing already committed images or annotations", async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#22aa44" } }).png().toBuffer();
    const fetch = vi.fn(async () => new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetch);
    await dbModule.db.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default", downloadImagesEnabled: true }, update: { downloadImagesEnabled: true } });
    await dbModule.db.taggingRule.create({ data: { userId, rule: 'title = "Recover post-create work"', tags: ["post-create-recovered"] } });
    const entry = normalized(`https://93.184.216.34/tag-recovery-${randomUUID()}`, "Recover post-create work");
    entry.content = '<p>Persisted article.</p><img src="https://93.184.216.34/recovery.png">';
    entry.annotations = [{ text: "A recovered annotation", quote: "", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await dbModule.db.$executeRawUnsafe(`CREATE TRIGGER fail_import_tag BEFORE INSERT ON "Tag"
      WHEN NEW.label = 'post-create-recovered' BEGIN SELECT RAISE(FAIL, 'tag storage unavailable'); END`);

    try {
      expect(await queue.processImportJob(job.id, { now: new Date("2030-05-05T00:00:00Z") }))
        .toMatchObject({ status: "pending", imported: 0, skipped: 0 });
    } finally {
      await dbModule.db.$executeRawUnsafe('DROP TRIGGER fail_import_tag');
    }
    const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
    const beforeRetry = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true } });
    expect(beforeRetry.images).toHaveLength(1);
    const mediaPath = resolve(directory, "media", beforeRetry.images[0].relativePath);
    const mediaBytes = await readFile(mediaPath);

    expect(await queue.processImportJob(job.id, { now: new Date("2030-05-05T00:01:00Z") }))
      .toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
    const recovered = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true, tags: true, annotations: true } });
    expect(recovered.tags.map(({ label }) => label)).toEqual(["post-create-recovered"]);
    expect(recovered.images).toEqual(beforeRetry.images);
    expect(recovered.content).toBe(beforeRetry.content);
    expect(recovered.annotations.map(({ text }) => text)).toEqual(["A recovered annotation"]);
    expect(await readFile(mediaPath)).toEqual(mediaBytes);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("retries image publication failures and removes only unpublished media files", async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#8844aa" } }).png().toBuffer();
    const fetch = vi.fn(async () => new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetch);
    await dbModule.db.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default", downloadImagesEnabled: true }, update: { downloadImagesEnabled: true } });
    await dbModule.db.taggingRule.create({ data: { userId, rule: 'title = "Retry image publication"', tags: ["image-recovered"] } });
    const entry = normalized(`https://93.184.216.34/image-retry-${randomUUID()}`, "Retry image publication");
    entry.content = '<p>Image publication.</p><img src="https://93.184.216.34/retry.png">';
    entry.annotations = [{ text: "One image retry note", quote: "", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await dbModule.db.$executeRawUnsafe(`CREATE TRIGGER fail_import_image BEFORE INSERT ON "EntryImage"
      BEGIN SELECT RAISE(FAIL, 'image storage unavailable'); END`);
    try {
      expect(await queue.processImportJob(job.id, { now: new Date("2030-05-06T00:00:00Z") }))
        .toMatchObject({ status: "pending", imported: 0, skipped: 0 });
    } finally {
      await dbModule.db.$executeRawUnsafe('DROP TRIGGER fail_import_image');
    }
    const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
    const beforeRetry = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true, tags: true } });
    expect(beforeRetry.images).toEqual([]);
    expect(beforeRetry.tags).toEqual([]);
    expect(beforeRetry.content).toContain("https://93.184.216.34/retry.png");
    expect(await readdir(resolve(directory, "media", userId, item.entryId!))).toEqual([]);

    expect(await queue.processImportJob(job.id, { now: new Date("2030-05-06T00:01:00Z") }))
      .toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
    const recovered = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true, tags: true, annotations: true } });
    expect(recovered.images).toHaveLength(1);
    expect(recovered.content).toContain(`/media/${recovered.images[0].id}`);
    expect(recovered.tags.map(({ label }) => label)).toEqual(["image-recovered"]);
    expect(recovered.annotations.map(({ text }) => text)).toEqual(["One image retry note"]);
    expect(await readdir(resolve(directory, "media", userId, item.entryId!))).toEqual([basename(recovered.images[0].relativePath)]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("honors disabled image capture during recovery without leaving broken local references", async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: "#cc8844" } }).png().toBuffer();
    const fetch = vi.fn(async () => new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetch);
    await dbModule.db.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default", downloadImagesEnabled: true }, update: { downloadImagesEnabled: true } });
    const imageUrl = "https://93.184.216.34/policy.png";
    const entry = normalized(`https://93.184.216.34/policy-retry-${randomUUID()}`, "Capture policy recovery");
    entry.content = `<p>Policy change.</p><picture><source srcset="${imageUrl} 1x"><img src="${imageUrl}"></picture><video poster="${imageUrl}"></video>`;
    entry.previewPicture = imageUrl;
    entry.annotations = [{ text: "Pause for capture policy", quote: "", ranges: [] }];
    const job = await queue.enqueueNormalizedImport(userId, "wallabag", [entry]);
    await dbModule.db.$executeRawUnsafe(`CREATE TRIGGER fail_policy_annotation BEFORE INSERT ON "Annotation"
      WHEN NEW.text = 'Pause for capture policy' BEGIN SELECT RAISE(FAIL, 'annotation unavailable'); END`);
    try {
      expect(await queue.processImportJob(job.id, { now: new Date("2030-05-07T00:00:00Z") })).toMatchObject({ status: "pending" });
    } finally {
      await dbModule.db.$executeRawUnsafe('DROP TRIGGER fail_policy_annotation');
    }
    await dbModule.db.instanceConfiguration.update({ where: { id: "default" }, data: { downloadImagesEnabled: false } });

    expect(await queue.processImportJob(job.id, { now: new Date("2030-05-07T00:01:00Z") }))
      .toMatchObject({ status: "completed", imported: 1, skipped: 0, failed: 0 });
    const item = await dbModule.db.importJobItem.findFirstOrThrow({ where: { jobId: job.id } });
    const recovered = await dbModule.db.entry.findUniqueOrThrow({ where: { id: item.entryId! }, include: { images: true } });
    expect(recovered.images).toEqual([]);
    expect(recovered.content).not.toContain("/media/");
    expect(recovered.content).toContain(`src="${imageUrl}"`);
    expect(recovered.content).toContain(`srcset="${imageUrl} 1x"`);
    expect(recovered.content).toContain(`poster="${imageUrl}"`);
    expect(recovered.previewPicture).toBe(imageUrl);
    expect(await readdir(resolve(directory, "media", userId, item.entryId!))).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

function normalized(url: string, title: string): NormalizedImportEntry {
  return {
    url,
    title,
    content: "<p>Offline import content.</p>",
    tags: [],
    archived: false,
    starred: false,
    publishedBy: [],
    annotations: [],
  };
}

function createUrlHash(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((fulfilled, rejected) => { resolve = fulfilled; reject = rejected; });
  return { promise, resolve, reject };
}
