import { createHash, randomUUID } from "node:crypto";

import type { ImportJob, ImportJobItem, Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { createEntryWithResult, finalizeEntryCreation, hashUrl, PageUnavailableError } from "@/lib/entries";
import { InvalidEntryUrlError, parseEntryUrl } from "@wallaby/shared";
import { parseImport, resolveImportSource, type ImportSource, type NormalizedImportEntry } from "@/lib/importers";
import { log } from "@/lib/log";
import { markLoopAlive, recordJob, runWorkerLoop, trackJob, type JobOutcome } from "@/lib/worker-jobs";

const itemConcurrency = 3;
/**
 * Items one claim processes before the job goes back to the queue, so a long import takes turns
 * with the others (each feed check queues a small one) instead of holding the worker for hours.
 */
export const importItemsPerClaim = 50;
const maximumJobAttempts = 5;
const maximumItemAttempts = 3;
const staleLockMs = 5 * 60 * 1_000;
const heartbeatIntervalMs = 30_000;

class ImportClaimLostError extends Error {
  constructor() {
    super("Import job claim is no longer owned by this worker");
    this.name = "ImportClaimLostError";
  }
}

export type ImportWorkerResult = {
  id: string;
  status: string;
  total: number;
  imported: number;
  skipped: number;
  failed: number;
  /** The claim failed as a whole, and the job waits to be tried again. */
  retrying?: boolean;
};

/** Queues a file under its detected format, so the import history names what was actually imported. */
export async function enqueueImportFile(userId: string, source: ImportSource, filename: string, input: string): Promise<ImportJob> {
  const format = resolveImportSource(source, filename, input);
  return enqueueNormalizedImport(userId, format, parseImport(format, filename, input));
}

export async function enqueueNormalizedImport(userId: string, source: string, entries: NormalizedImportEntry[]): Promise<ImportJob> {
  if (!entries.length) throw new Error("No importable entries were provided");
  if (entries.length > 5_000) throw new Error("A single import is limited to 5,000 entries");
  return db.importJob.create({
    data: {
      userId,
      source,
      status: "pending",
      total: entries.length,
      items: { createMany: { data: entries.map((entry, position) => ({ position, payload: encodeImportEntry(entry) })) } },
    },
  });
}

type ProcessOptions = {
  workerId?: string;
  now?: Date;
  /** Stops taking new items when it aborts; the job goes back to the queue without using an attempt. */
  signal?: AbortSignal;
  /** Items this claim processes before the job goes back to the queue (all of them by default). */
  itemLimit?: number;
};

async function processNextImportJob(options: ProcessOptions = {}): Promise<ImportWorkerResult | null | undefined> {
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID()}`;
  const now = options.now ?? new Date();
  const claimed = await claimImportJob(undefined, workerId, now);
  // Undefined: nothing to claim. Null: claimed, but handed back (shutdown, or the claim was lost).
  if (!claimed) return undefined;
  return processClaimedImportJob(claimed, now, options);
}

/** Claims and processes one job now, all of its items unless `itemLimit` says otherwise (the CLI and tests). */
export async function processImportJob(jobId: string, options: ProcessOptions = {}): Promise<ImportWorkerResult | null> {
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID()}`;
  const now = options.now ?? new Date();
  const claimed = await claimImportJob(jobId, workerId, now);
  if (!claimed) return null;
  return processClaimedImportJob(claimed, now, options);
}

/**
 * Moves a reader's waiting import to the front of the queue, its items' retry waits included, for
 * the worker to take next ("Run now"). Returns whether there was such a job.
 */
export async function expediteImportJob(userId: string, jobId: string, now = new Date()): Promise<boolean> {
  return db.$transaction(async (transaction) => {
    // Just ahead of the job that has waited longest, so the worker's next claim takes it.
    const first = await transaction.importJob.findFirst({ where: { status: "pending", id: { not: jobId } }, orderBy: { availableAt: "asc" }, select: { availableAt: true } });
    const availableAt = new Date(Math.min(now.getTime(), (first?.availableAt.getTime() ?? Number.POSITIVE_INFINITY) - 1));
    const updated = await transaction.importJob.updateMany({ where: { id: jobId, userId, status: "pending" }, data: { availableAt } });
    if (updated.count !== 1) return false;
    await transaction.importJobItem.updateMany({ where: { jobId, status: "pending", availableAt: { gt: now } }, data: { availableAt: now } });
    return true;
  });
}

export async function runImportWorker(options: {
  once?: boolean;
  maxJobs?: number;
  pollMs?: number;
  workerId?: string;
  signal?: AbortSignal;
  itemLimit?: number;
} = {}): Promise<number> {
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID()}`;
  const maxJobs = options.maxJobs ?? (options.once ? 1 : Number.POSITIVE_INFINITY);
  const pollMs = Math.max(100, Math.min(options.pollMs ?? 2_000, 60_000));
  // A single pass (`--once`) finishes the job it takes; the continuous worker takes turns between jobs.
  const itemLimit = options.itemLimit ?? (options.once ? Number.POSITIVE_INFINITY : importItemsPerClaim);
  let processed = 0;
  await runWorkerLoop("imports", { once: options.once, signal: options.signal, idleMs: pollMs }, async () => {
    const job = await processNextImportJob({ workerId, signal: options.signal, itemLimit });
    if (job === undefined) return false;
    processed += 1;
    return processed < maxJobs || "stop";
  });
  return processed;
}

async function claimImportJob(jobId: string | undefined, workerId: string, now: Date): Promise<ImportJob | null> {
  const staleBefore = new Date(now.getTime() - staleLockMs);
  const exhausted = await db.importJob.findMany({
    where: {
      id: jobId,
      attempts: { gte: maximumJobAttempts },
      OR: [{ status: "pending" }, { status: "processing", lockedAt: { lte: staleBefore } }],
    },
  });
  for (const job of exhausted) {
    await db.$transaction(async (transaction) => {
      const claimId = `${workerId}:${randomUUID()}`;
      const claimed = await transaction.importJob.updateMany({
        where: { id: job.id, status: job.status, attempts: job.attempts, lockedAt: job.lockedAt, workerId: job.workerId },
        data: { status: "processing", lockedAt: now, heartbeatAt: now, workerId: claimId },
      });
      if (claimed.count !== 1) return;
      await reconcileImportJob({ ...job, status: "processing", workerId: claimId }, now, "Import worker retry limit reached", transaction);
    });
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = await db.importJob.findFirst({
      where: {
        id: jobId,
        attempts: { lt: maximumJobAttempts },
        OR: [
          { status: "pending", availableAt: { lte: now } },
          { status: "processing", lockedAt: { lte: staleBefore } },
        ],
      },
      orderBy: [{ availableAt: "asc" }, { createdAt: "asc" }],
    });
    if (!candidate) return null;
    const claimId = `${workerId}:${randomUUID()}`;
    const claimed = await db.importJob.updateMany({
      where: { id: candidate.id, status: candidate.status, attempts: candidate.attempts, lockedAt: candidate.lockedAt, workerId: candidate.workerId },
      data: {
        status: "processing",
        attempts: { increment: 1 },
        lockedAt: now,
        heartbeatAt: now,
        workerId: claimId,
        startedAt: candidate.startedAt ?? now,
        error: null,
      },
    });
    if (claimed.count === 1) return db.importJob.findFirst({ where: { id: candidate.id, status: "processing", workerId: claimId } });
  }
  return null;
}

function batchOutcome(result: ImportWorkerResult | null): JobOutcome {
  if (!result) return "retried";
  if (result.status === "failed") return "failed";
  return result.status === "pending" && result.retrying ? "retried" : "succeeded";
}

/** One claim of a job, in a span and counted as an `import_batch`; a job that ends is counted as an `import`. */
async function processClaimedImportJob(job: ImportJob, now: Date, options: ProcessOptions): Promise<ImportWorkerResult | null> {
  if (!job.startedAt || job.startedAt.getTime() === now.getTime()) log("info", "imports.job_started", { jobId: job.id, source: job.source, total: job.total, attempt: job.attempts });
  const result = await trackJob("import_batch", { jobId: job.id, source: job.source, attempt: job.attempts }, () => processClaim(job, now, options), batchOutcome);
  if (result && (result.status === "completed" || result.status === "failed")) {
    const fields = { jobId: job.id, source: job.source, total: result.total, imported: result.imported, skipped: result.skipped, failed: result.failed, attempts: job.attempts };
    if (result.status === "completed") log("info", "imports.job_finished", fields);
    else log("error", "imports.job_failed", { ...fields, final: true });
    const started = job.startedAt ?? now;
    recordJob("import", result.status === "completed" ? "succeeded" : "failed", (Date.now() - started.getTime()) / 1000);
  }
  return result;
}

async function processClaim(job: ImportJob, now: Date, { signal, itemLimit = Number.POSITIVE_INFINITY }: ProcessOptions): Promise<ImportWorkerResult | null> {
  const heartbeat = startImportHeartbeat(job, now);
  try {
    await db.importJobItem.updateMany({
      where: { jobId: job.id, status: { in: ["pending", "processing"] }, attempts: { gte: maximumItemAttempts }, job: jobClaimWhere(job) },
      data: { status: "failed", error: "Import item retry limit reached", lockedAt: null, workerId: null },
    });
    await db.importJobItem.updateMany({
      where: { jobId: job.id, status: "processing", job: jobClaimWhere(job) },
      data: { status: "pending", lockedAt: null, workerId: null },
    });
    const processingAt = new Date(Math.max(now.getTime(), Date.now()));
    const items = await db.importJobItem.findMany({
      where: { jobId: job.id, status: "pending", availableAt: { lte: processingAt } },
      orderBy: { position: "asc" },
      ...(Number.isFinite(itemLimit) ? { take: Math.max(1, itemLimit) } : {}),
    });
    const uniqueItems = await skipRepeatedPendingItems(job, items);
    const { finished } = await mapWithConcurrency(uniqueItems, itemConcurrency, (item) => {
      heartbeat.check();
      return processImportItem(job, item, processingAt);
    }, () => signal?.aborted === true);
    await heartbeat.stop();
    heartbeat.check();
    // Handed back before its end (more items than one claim takes, or shutdown): its turn didn't fail,
    // so it gets its attempt back.
    const handedBack = finished < uniqueItems.length || items.length >= itemLimit;
    const result = await reconcileImportJob(job, now, undefined, undefined, { handedBack });
    if (signal?.aborted && result.status === "pending") log("info", "imports.job_requeued", { jobId: job.id, imported: result.imported, total: result.total });
    return result;
  } catch (error) {
    await heartbeat.stop();
    if (error instanceof ImportClaimLostError) return null;
    const message = error instanceof Error ? error.message.slice(0, 2_000) : "Import worker failed";
    try {
      if (job.attempts >= maximumJobAttempts) return await reconcileImportJob(job, now, message);
      const updated = await db.$transaction((transaction) => updateClaimedJob(job, {
        status: "pending",
        error: message,
        availableAt: new Date(now.getTime() + retryDelayMs(job.attempts)),
        lockedAt: null,
        heartbeatAt: null,
        workerId: null,
      }, transaction));
      log("warn", "imports.job_failed", { jobId: job.id, source: job.source, attempts: job.attempts, final: false }, error);
      return { ...summarizeJob(updated), retrying: true };
    } catch (retryError) {
      if (retryError instanceof ImportClaimLostError) return null;
      throw retryError;
    }
  } finally {
    await heartbeat.stop();
  }
}

function jobClaimWhere(job: ImportJob) {
  return { id: job.id, status: "processing", workerId: job.workerId, attempts: job.attempts };
}

async function renewImportClaim(job: ImportJob, now: Date, client: Prisma.TransactionClient = db): Promise<void> {
  const renewed = await client.importJob.updateMany({
    where: jobClaimWhere(job),
    data: { lockedAt: now, heartbeatAt: now },
  });
  if (renewed.count !== 1) throw new ImportClaimLostError();
}

async function updateClaimedJob(job: ImportJob, data: Prisma.ImportJobUpdateManyMutationInput, client: Prisma.TransactionClient): Promise<ImportJob> {
  const updated = await client.importJob.updateMany({ where: jobClaimWhere(job), data });
  if (updated.count !== 1) throw new ImportClaimLostError();
  return client.importJob.findUniqueOrThrow({ where: { id: job.id } });
}

async function updateClaimedItem(
  job: ImportJob,
  item: ImportJobItem,
  data: Prisma.ImportJobItemUpdateManyMutationInput,
  client: Prisma.TransactionClient = db,
): Promise<void> {
  const updated = await client.importJobItem.updateMany({
    where: { id: item.id, status: "processing", workerId: job.workerId, attempts: item.attempts + 1, job: jobClaimWhere(job) },
    data,
  });
  if (updated.count !== 1) throw new ImportClaimLostError();
}

function startImportHeartbeat(job: ImportJob, now: Date) {
  const started = Date.now();
  let inFlight: Promise<void> | undefined;
  let failure: { error: unknown } | undefined;
  const timer = setInterval(() => {
    if (inFlight || failure) return;
    const heartbeatAt = new Date(now.getTime() + Date.now() - started);
    inFlight = renewImportClaim(job, heartbeatAt).then(() => markLoopAlive(), (error: unknown) => {
      failure = { error };
    }).finally(() => { inFlight = undefined; });
  }, heartbeatIntervalMs);
  return {
    check() { if (failure) throw failure.error; },
    async stop() {
      clearInterval(timer);
      await inFlight;
    },
  };
}

async function processImportItem(job: ImportJob, item: ImportJobItem, now: Date): Promise<void> {
  const claimed = await db.importJobItem.updateMany({
    where: { id: item.id, status: "pending", attempts: item.attempts, availableAt: { lte: now }, job: jobClaimWhere(job) },
    data: { status: "processing", attempts: { increment: 1 }, lockedAt: now, workerId: job.workerId, error: null },
  });
  if (claimed.count !== 1) throw new ImportClaimLostError();
  let importedEntryId = item.entryId;
  try {
    const entry = decodeImportEntry(item.payload);
    if (item.entryId) {
      const owned = await db.entry.findFirst({ where: { id: item.entryId, userId: job.userId }, select: { id: true } });
      if (!owned) throw new Error("The imported entry disappeared before the item completed");
      await finalizeEntryCreation(job.userId, owned.id, (transaction, entryId) => updateClaimedItem(job, item, { entryId }, transaction));
      await completeImportItem(job, item, owned.id, entry.annotations);
      return;
    }
    const existing = await db.entry.findUnique({ where: { userId_urlHash: { userId: job.userId, urlHash: hashUrl(entry.url) } }, select: { id: true } });
    if (existing) {
      await updateClaimedItem(job, item, { status: "skipped", entryId: existing.id, lockedAt: null, workerId: null });
      return;
    }
    const result = await createEntryWithResult(job.userId, entry, async (transaction, entryId) => {
      await updateClaimedItem(job, item, { entryId }, transaction);
      importedEntryId = entryId;
    });
    if (!result.created) {
      await updateClaimedItem(job, item, { status: "skipped", entryId: result.entry.id, lockedAt: null, workerId: null });
      return;
    }
    await completeImportItem(job, item, result.entry.id, entry.annotations);
  } catch (error) {
    if (error instanceof ImportClaimLostError) throw error;
    const entry = tryDecodeImportEntry(item.payload);
    const existing = entry && !importedEntryId ? await db.entry.findUnique({ where: { userId_urlHash: { userId: job.userId, urlHash: hashUrl(entry.url) } }, select: { id: true } }) : null;
    if (existing) {
      await updateClaimedItem(job, item, { status: "skipped", entryId: existing.id, error: null, lockedAt: null, workerId: null });
      return;
    }
    const attempts = item.attempts + 1;
    const message = error instanceof Error ? error.message.slice(0, 2_000) : "Entry import failed";
    // An unsaveable URL or a page that is gone will never succeed, so it does not spend the retry budget.
    const permanent = error instanceof InvalidEntryUrlError || (error instanceof PageUnavailableError && !error.transient);
    await updateClaimedItem(job, item, attempts >= maximumItemAttempts || permanent
      ? { status: "failed", error: message, lockedAt: null, workerId: null }
      : { status: "pending", error: message, availableAt: new Date(now.getTime() + retryDelayMs(attempts)), lockedAt: null, workerId: null });
  }
}

async function completeImportItem(job: ImportJob, item: ImportJobItem, entryId: string, annotations: NormalizedImportEntry["annotations"]): Promise<void> {
  await db.$transaction(async (transaction) => {
    await updateClaimedItem(job, item, { entryId }, transaction);
    await persistAnnotations(transaction, job.userId, entryId, item.id, annotations);
    await updateClaimedItem(job, item, { status: "completed", entryId, error: null, lockedAt: null, workerId: null }, transaction);
  });
}

async function skipRepeatedPendingItems(job: ImportJob, items: ImportJobItem[]): Promise<ImportJobItem[]> {
  const seen = new Set<string>();
  const unique: ImportJobItem[] = [];
  const repeated: ImportJobItem[] = [];
  for (const item of items) {
    const entry = tryDecodeImportEntry(item.payload);
    const key = entry ? hashUrl(entry.url) : `invalid:${item.id}`;
    if (seen.has(key)) repeated.push(item);
    else { seen.add(key); unique.push(item); }
  }
  if (repeated.length) {
    const skipped = await db.importJobItem.updateMany({
      where: { id: { in: repeated.map((item) => item.id) }, status: "pending", job: jobClaimWhere(job) },
      data: { status: "skipped", error: "Duplicate URL within this import", lockedAt: null, workerId: null },
    });
    if (skipped.count !== repeated.length) throw new ImportClaimLostError();
  }
  return unique;
}

async function persistAnnotations(client: Prisma.TransactionClient, userId: string, entryId: string, itemId: string, annotations: NormalizedImportEntry["annotations"]): Promise<void> {
  for (const [index, annotation] of annotations.entries()) {
    const id = `imp_${createHash("sha256").update(`${itemId}:${index}`).digest("hex").slice(0, 28)}`;
    await client.annotation.upsert({
      where: { id },
      create: { id, userId, entryId, ...annotation },
      update: { text: annotation.text, quote: annotation.quote, ranges: annotation.ranges },
    });
  }
}

async function reconcileImportJob(
  job: ImportJob,
  now: Date,
  failure?: string,
  client?: Prisma.TransactionClient,
  { handedBack = false }: { handedBack?: boolean } = {},
): Promise<ImportWorkerResult> {
  if (!client) return db.$transaction((transaction) => reconcileImportJob(job, now, failure, transaction, { handedBack }));
  await renewImportClaim(job, now, client);
  const jobId = job.id;
  // Job attempts count turns that crashed or stalled; a turn that ran to its end (items left waiting
  // for their own retry, or handed back) never fails the rest, which have their own attempt limit.
  if (failure) {
    await client.importJobItem.updateMany({
      where: { jobId, status: { in: ["pending", "processing"] }, job: jobClaimWhere(job) },
      data: { status: "failed", error: failure ?? "Import worker retry limit reached", lockedAt: null, workerId: null },
    });
  }
  const grouped = await client.importJobItem.groupBy({ by: ["status"], where: { jobId }, _count: { _all: true } });
  const counts = new Map(grouped.map((group) => [group.status, group._count._all]));
  const imported = counts.get("completed") ?? 0;
  const skipped = counts.get("skipped") ?? 0;
  const failed = counts.get("failed") ?? 0;
  const remaining = (counts.get("pending") ?? 0) + (counts.get("processing") ?? 0);
  if (remaining) {
    const next = await client.importJobItem.aggregate({ where: { jobId, status: "pending" }, _min: { availableAt: true } });
    const updated = await updateClaimedJob(job, {
      status: "pending",
      imported,
      skipped,
      failed,
      error: failed ? `${failed} entries exhausted their retry limit` : skipped ? `${skipped} duplicate entries skipped` : null,
      // A job handed back goes behind the jobs already waiting. A turn that didn't fail gets its attempt back.
      ...(handedBack ? { availableAt: new Date(Math.max(now.getTime(), Date.now(), next._min.availableAt?.getTime() ?? 0)) } : { availableAt: next._min.availableAt ?? now }),
      ...(failure ? {} : { attempts: { decrement: 1 } }),
      lockedAt: null,
      heartbeatAt: null,
      workerId: null,
    }, client);
    return summarizeJob(updated);
  }
  const status = failure || imported + skipped === 0 && failed > 0 ? "failed" : "completed";
  const updated = await updateClaimedJob(job, {
    status,
    imported,
    skipped,
    failed,
    error: failure ?? ([skipped ? `${skipped} duplicate entries skipped` : "", failed ? `${failed} entries failed` : ""].filter(Boolean).join("; ") || null),
    completedAt: now,
    lockedAt: null,
    heartbeatAt: null,
    workerId: null,
  }, client);
  return summarizeJob(updated);
}

function encodeImportEntry(entry: NormalizedImportEntry): Prisma.InputJsonValue {
  return {
    ...entry,
    createdAt: entry.createdAt?.toISOString() ?? null,
    publishedAt: entry.publishedAt?.toISOString() ?? null,
    originUrl: entry.originUrl ?? null,
    title: entry.title ?? null,
    content: entry.content ?? null,
  };
}

function decodeImportEntry(payload: Prisma.JsonValue): NormalizedImportEntry {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Import item payload is invalid");
  const candidate = payload as Record<string, Prisma.JsonValue>;
  if (typeof candidate.url !== "string") throw new Error("Import item URL is missing");
  const url = parseEntryUrl(candidate.url);
  if (!Array.isArray(candidate.tags) || !Array.isArray(candidate.publishedBy) || !Array.isArray(candidate.annotations)) throw new Error("Import item collections are invalid");
  return {
    url: url.toString(),
    title: typeof candidate.title === "string" ? candidate.title : undefined,
    content: typeof candidate.content === "string" ? candidate.content : undefined,
    tags: candidate.tags.filter((value): value is string => typeof value === "string"),
    archived: candidate.archived === true,
    starred: candidate.starred === true,
    createdAt: parseStoredDate(candidate.createdAt),
    publishedAt: parseStoredDate(candidate.publishedAt),
    originUrl: typeof candidate.originUrl === "string" ? candidate.originUrl : undefined,
    previewPicture: typeof candidate.previewPicture === "string" ? candidate.previewPicture : undefined,
    publishedBy: candidate.publishedBy.filter((value): value is string => typeof value === "string"),
    annotations: candidate.annotations.flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const annotation = value as Record<string, Prisma.JsonValue>;
      if (typeof annotation.text !== "string" || typeof annotation.quote !== "string" || !Array.isArray(annotation.ranges)) return [];
      const ranges = annotation.ranges.flatMap((rangeValue) => {
        if (!rangeValue || typeof rangeValue !== "object" || Array.isArray(rangeValue)) return [];
        const range = rangeValue as Record<string, Prisma.JsonValue>;
        return typeof range.start === "string" && typeof range.end === "string" && typeof range.startOffset === "number" && typeof range.endOffset === "number"
          ? [{ start: range.start, startOffset: range.startOffset, end: range.end, endOffset: range.endOffset }]
          : [];
      });
      return [{ text: annotation.text, quote: annotation.quote, ranges }];
    }),
  };
}

function tryDecodeImportEntry(payload: Prisma.JsonValue): NormalizedImportEntry | null {
  try { return decodeImportEntry(payload); }
  catch { return null; }
}

function parseStoredDate(value: Prisma.JsonValue | undefined): Date | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function retryDelayMs(attempt: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attempt - 1));
}

function summarizeJob(job: ImportJob): ImportWorkerResult {
  return { id: job.id, status: job.status, total: job.total, imported: job.imported, skipped: job.skipped, failed: job.failed };
}

/** Runs `task` over `values`, `concurrency` at a time, taking no new value once `stop` says so; returns how many it started. */
async function mapWithConcurrency<T>(values: T[], concurrency: number, task: (value: T) => Promise<void>, stop: () => boolean = () => false): Promise<{ finished: number }> {
  let index = 0;
  let failure: { error: unknown } | undefined;
  async function worker() {
    while (!failure && index < values.length && !stop()) {
      const current = index++;
      try { await task(values[current]); }
      catch (error) { failure ??= { error }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
  if (failure) throw failure.error;
  return { finished: index };
}
