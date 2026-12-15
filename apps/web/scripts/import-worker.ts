import type { Server } from "node:http";

import { runAiWorker } from "../lib/ai/artifacts";
import { runBriefingScheduler } from "../lib/briefings";
import { db } from "../lib/db";
import { runFeedWorker } from "../lib/feeds/subscriptions";
import { runImportWorker } from "../lib/import-queue";
import { runNewsletterWorker } from "../lib/newsletters/inbox";
import { runSpeechWarmer } from "../lib/listening/warm";
import { log, serviceVersion } from "../lib/log";
import { pruneExpiredRecords } from "../lib/maintenance";
import { collectProcess } from "../lib/metrics";
import { collectDatabase } from "../lib/metrics-collectors";
import { retryUnfetchedEntries } from "../lib/unfetched";
import { validateProductionEnvironment } from "../lib/production-config";
import { storageUsage } from "../lib/storage";
import { startTracing } from "../lib/tracing";
import { loopStallMs, startHeartbeat } from "../lib/worker-heartbeat";
import { stalledLoops, trackJob } from "../lib/worker-jobs";
import { startMetricsServer, workerMetricsPort } from "../lib/worker-metrics";

// Before anything else, so every job's span is recorded.
const stopTracing = startTracing("wallaby-worker");

if (process.env.NODE_ENV === "production") {
  const { warnings } = validateProductionEnvironment();
  for (const warning of warnings) log("warn", "configuration.warning", { message: warning });
}

const once = process.argv.includes("--once");
const controller = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log("info", "worker.stopping", { signal });
    controller.abort();
  });
}

const pruneIntervalMs = 60 * 60 * 1_000;

/**
 * A continuous worker also clears expired credentials and old import payloads, and logs how much
 * each storage folder holds.
 */
async function prune(): Promise<void> {
  try {
    const counts = await trackJob("maintenance", {}, () => pruneExpiredRecords());
    log("info", "maintenance.pruned", counts);
  } catch (error) {
    log("error", "maintenance.prune_failed", {}, error);
  }
  try {
    log("info", "maintenance.storage", { folders: await storageUsage() });
  } catch (error) {
    log("error", "maintenance.storage_failed", {}, error);
  }
}

/** Links saved while their site was failing are fetched again, hourly. */
async function retryUnfetched(): Promise<void> {
  try {
    const counts = await trackJob("unfetched_retry", {}, () => retryUnfetchedEntries());
    if (counts.tried) log("info", "entries.unfetched_retried", counts);
  } catch (error) {
    log("error", "entries.unfetched_retry_failed", {}, error);
  }
}

/**
 * A continuous worker's loop ends only at shutdown. One that ends otherwise (or throws) stops the
 * whole worker with a failing exit code, so the container restarts it rather than running on
 * without, say, its imports while the heartbeat stays fresh.
 */
async function supervised<T>(name: string, run: Promise<T>): Promise<T> {
  try {
    const result = await run;
    if (!once && !controller.signal.aborted) throw new Error(`The ${name} loop ended on its own`);
    return result;
  } catch (error) {
    if (!controller.signal.aborted) {
      log("error", "worker.loop_exited", { loop: name }, error);
      process.exitCode = 1;
      controller.abort();
    }
    throw error;
  }
}

async function main(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  let metrics: Server | undefined;
  if (!once) {
    // The container's health check reads the heartbeat file's age; a hung loop stops the beats.
    startHeartbeat(controller.signal, { stalled: () => stalledLoops(loopStallMs) });
    void prune();
    timer = setInterval(() => { void prune(); void retryUnfetched(); }, pruneIntervalMs);
    timer.unref();
    const port = workerMetricsPort();
    if (port !== null) {
      collectProcess("worker", serviceVersion());
      collectDatabase();
      metrics = await startMetricsServer(port);
    }
  }
  log("info", "worker.started", { once, metricsPort: metrics ? workerMetricsPort() : undefined });
  try {
    // Imports, Wallaby Studio's queued work (documents, audio overview scripts, illustrations),
    // feed checks, newsletter mailboxes, daily briefings, and speech plans for queued articles share
    // the worker. New feed items join the import queue.
    // Every loop winds down (finishing or handing back its job) before the database closes.
    const results = await Promise.allSettled([
      supervised("imports", runImportWorker({ once, signal: controller.signal })),
      supervised("ai", runAiWorker({ once, signal: controller.signal })),
      supervised("feeds", runFeedWorker({ once, signal: controller.signal })),
      supervised("newsletters", runNewsletterWorker({ once, signal: controller.signal })),
      supervised("briefings", runBriefingScheduler({ once, signal: controller.signal })),
      supervised("speech_plans", runSpeechWarmer({ once, signal: controller.signal })),
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) {
      // A continuous worker's loop failure has been logged already, as worker.loop_exited.
      if (once) throw failure.reason;
      return;
    }
    const [processed, generated, feeds, mailboxes, briefings, plans] = results.map((result) => (result as PromiseFulfilledResult<number>).value);
    const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;
    if (once) console.info(`Processed ${count(processed, "import job")}, ${count(generated, "Studio item")}, ${count(briefings, "briefing")}, and ${count(plans, "speech plan")}; checked ${count(feeds, "feed")} and ${count(mailboxes, "newsletter mailbox", "newsletter mailboxes")}.`);
  } finally {
    clearInterval(timer);
    await new Promise<void>((resolve) => metrics ? metrics.close(() => resolve()) : resolve());
    await db.$disconnect();
    await stopTracing?.().catch((error: unknown) => log("warn", "worker.tracing_flush_failed", {}, error));
  }
}

void main().then(
  () => log("info", "worker.stopped", { exitCode: process.exitCode ?? 0 }),
  (error: unknown) => {
    log("error", "worker.crashed", {}, error);
    process.exitCode = 1;
  },
);
