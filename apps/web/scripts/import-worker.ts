import { runAiWorker } from "../lib/ai/artifacts";
import { runBriefingScheduler } from "../lib/briefings";
import { db } from "../lib/db";
import { runFeedWorker } from "../lib/feeds/subscriptions";
import { runImportWorker } from "../lib/import-queue";
import { runNewsletterWorker } from "../lib/newsletters/inbox";
import { runSpeechWarmer } from "../lib/listening/warm";
import { log } from "../lib/log";
import { pruneExpiredRecords } from "../lib/maintenance";
import { retryUnfetchedEntries } from "../lib/unfetched";
import { validateProductionEnvironment } from "../lib/production-config";
import { storageUsage } from "../lib/storage";
import { startHeartbeat } from "../lib/worker-heartbeat";

if (process.env.NODE_ENV === "production") {
  const { warnings } = validateProductionEnvironment();
  for (const warning of warnings) log("warn", "configuration.warning", { message: warning });
}

const once = process.argv.includes("--once");
const controller = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => controller.abort());
}

const pruneIntervalMs = 60 * 60 * 1_000;

/**
 * A continuous worker also clears expired credentials and old import payloads, and logs how much
 * each storage folder holds.
 */
async function prune(): Promise<void> {
  try {
    const counts = await pruneExpiredRecords();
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
    const counts = await retryUnfetchedEntries();
    if (counts.tried) console.info(JSON.stringify({ level: "info", event: "entries.unfetched_retried", service: "wallaby", ...counts, timestamp: new Date().toISOString() }));
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "entries.unfetched_retry_failed", service: "wallaby", errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
  }
}

async function main(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  if (!once) {
    // The container's health check reads the heartbeat file's age.
    startHeartbeat(controller.signal);
    void prune();
    timer = setInterval(() => { void prune(); void retryUnfetched(); }, pruneIntervalMs);
    timer.unref();
  }
  try {
    // Imports, Wallaby Studio's queued work (documents, audio overview scripts, illustrations),
    // feed checks, newsletter mailboxes, daily briefings, and speech plans for queued articles share
    // the worker. New feed items join the import queue.
    const [processed, generated, feeds, mailboxes, briefings, plans] = await Promise.all([
      runImportWorker({ once, signal: controller.signal }),
      runAiWorker({ once, signal: controller.signal }),
      runFeedWorker({ once, signal: controller.signal }),
      runNewsletterWorker({ once, signal: controller.signal }),
      runBriefingScheduler({ once, signal: controller.signal }),
      runSpeechWarmer({ once, signal: controller.signal }),
    ]);
    const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;
    if (once) console.info(`Processed ${count(processed, "import job")}, ${count(generated, "Studio item")}, ${count(briefings, "briefing")}, and ${count(plans, "speech plan")}; checked ${count(feeds, "feed")} and ${count(mailboxes, "newsletter mailbox", "newsletter mailboxes")}.`);
  } finally {
    clearInterval(timer);
    await db.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
