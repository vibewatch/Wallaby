import { utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { db } from "@/lib/db";
import { log, serviceVersion } from "@/lib/log";
import { storageRoot } from "@/lib/storage";

/**
 * The worker's sign of life. Every 30 seconds it writes its row in `WorkerHeartbeat` (which the
 * administration page shows) and then touches `worker-heartbeat` in the storage folder, which the
 * container's health check reads: a worker that cannot reach its database, or one of whose loops
 * has made no progress for ten minutes (`loopStallMs`), stops touching it.
 */

/** A worker loop without a finished pass (or a sign of progress from a long job) for this long counts as hung. */
export const loopStallMs = 10 * 60_000;

export const heartbeatIntervalMs = 30_000;
/** Rows of workers gone this long (an old container) are removed. */
const forgetAfterMs = 7 * 86_400_000;

export function heartbeatFile(): string {
  return join(storageRoot(), "worker-heartbeat");
}

export async function beat({ id = hostname(), startedAt, now = new Date(), file = heartbeatFile() }: { id?: string; startedAt: Date; now?: Date; file?: string }): Promise<void> {
  const fields = { pid: process.pid, version: serviceVersion(), startedAt, beatAt: now };
  await db.workerHeartbeat.upsert({ where: { id }, create: { id, ...fields }, update: fields });
  await db.workerHeartbeat.deleteMany({ where: { beatAt: { lt: new Date(now.getTime() - forgetAfterMs) } } });
  await writeFile(file, `${now.toISOString()}\n`);
  await utimes(file, now, now);
}

/** Beats now and every 30 seconds until `signal` aborts, skipping beats while `stalled` names any loop. */
export function startHeartbeat(signal: AbortSignal, { stalled = () => [] }: { stalled?: () => string[] } = {}): void {
  const startedAt = new Date();
  let failing = false;
  let stalledBefore = "";
  const run = async () => {
    const loops = stalled();
    if (loops.join(",") !== stalledBefore) {
      if (loops.length) log("error", "worker.loop_stalled", { loops });
      else log("info", "worker.loop_recovered");
      stalledBefore = loops.join(",");
    }
    if (loops.length) return;
    try {
      await beat({ startedAt });
      if (failing) log("info", "worker.heartbeat_recovered");
      failing = false;
    } catch (error) {
      if (!failing) log("error", "worker.heartbeat_failed", {}, error);
      failing = true;
    }
  };
  void run();
  const timer = setInterval(() => void run(), heartbeatIntervalMs);
  timer.unref();
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
}

/** The most recent beat of any worker, for the administration page. */
export async function latestHeartbeat() {
  return db.workerHeartbeat.findFirst({ orderBy: { beatAt: "desc" } });
}
