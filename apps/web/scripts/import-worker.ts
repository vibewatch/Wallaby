import { runAiWorker } from "../lib/ai/artifacts";
import { db } from "../lib/db";
import { runFeedWorker } from "../lib/feeds/subscriptions";
import { runImportWorker } from "../lib/import-queue";
import { runNewsletterWorker } from "../lib/newsletters/inbox";
import { pruneExpiredRecords } from "../lib/maintenance";
import { validateProductionEnvironment } from "../lib/production-config";

if (process.env.NODE_ENV === "production") {
  const { warnings } = validateProductionEnvironment();
  for (const warning of warnings) console.warn(JSON.stringify({ level: "warn", event: "configuration.warning", message: warning }));
}

const once = process.argv.includes("--once");
const controller = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => controller.abort());
}

const pruneIntervalMs = 60 * 60 * 1_000;

/** A continuous worker also clears expired credentials and old import payloads. */
async function prune(): Promise<void> {
  try {
    const counts = await pruneExpiredRecords();
    console.info(JSON.stringify({ level: "info", event: "maintenance.pruned", service: "wallaby", ...counts, timestamp: new Date().toISOString() }));
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "maintenance.prune_failed", service: "wallaby", errorType: error instanceof Error ? error.name : "UnknownError", timestamp: new Date().toISOString() }));
  }
}

async function main(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  if (!once) {
    void prune();
    timer = setInterval(() => void prune(), pruneIntervalMs);
    timer.unref();
  }
  try {
    // Imports, Wallaby Studio's queued work (documents, audio overview scripts, illustrations),
    // feed checks, and newsletter mailboxes share the worker. New feed items join the import queue.
    const [processed, generated, feeds, mailboxes] = await Promise.all([
      runImportWorker({ once, signal: controller.signal }),
      runAiWorker({ once, signal: controller.signal }),
      runFeedWorker({ once, signal: controller.signal }),
      runNewsletterWorker({ once, signal: controller.signal }),
    ]);
    if (once) console.info(`Processed ${processed} import job${processed === 1 ? "" : "s"} and ${generated} Studio item${generated === 1 ? "" : "s"}, and checked ${feeds} feed${feeds === 1 ? "" : "s"} and ${mailboxes} newsletter mailbox${mailboxes === 1 ? "" : "es"}.`);
  } finally {
    clearInterval(timer);
    await db.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
