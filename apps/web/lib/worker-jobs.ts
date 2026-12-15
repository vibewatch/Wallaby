import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as sleep } from "node:timers/promises";

import { log } from "@/lib/log";
import { jobDuration, jobsFinished } from "@/lib/metrics";
import { inSpan } from "@/lib/tracing";

/**
 * What the worker's loops share: one span and one `wallaby_jobs_total` count per job, waits that
 * stop at shutdown, a loop that survives a failed pass, and a record of when each loop last made
 * progress, which the heartbeat reads to tell a working worker from one whose loop has hung.
 */

export type JobOutcome = "succeeded" | "failed" | "retried";

/** Counts a job that finished, and how long it took. */
export function recordJob(kind: string, outcome: JobOutcome, seconds: number): void {
  jobsFinished.inc({ kind, outcome });
  jobDuration.observe({ kind }, Math.max(0, seconds));
}

/**
 * Runs one job in a span named `job.<kind>` and counts it. `outcomeOf` reads the outcome from the
 * result (succeeded by default), or null when there turned out to be nothing to do and the job is
 * not counted; a thrown error counts as failed and is rethrown.
 */
export async function trackJob<T>(
  kind: string,
  attributes: Record<string, string | number | boolean | undefined>,
  work: () => Promise<T>,
  outcomeOf: (result: T) => JobOutcome | null = () => "succeeded",
): Promise<T> {
  const started = performance.now();
  let outcome: JobOutcome | null = "failed";
  try {
    return await inSpan(`job.${kind}`, attributes, async (span) => {
      const result = await work();
      outcome = outcomeOf(result);
      if (outcome) span.setAttribute("outcome", outcome);
      return result;
    });
  } finally {
    if (outcome) recordJob(kind, outcome, (performance.now() - started) / 1000);
  }
}

/** Waits `ms`, or until `signal` aborts; never rejects because of the abort. */
export async function idle(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}

const progress = new Map<string, number>();
const currentLoop = new AsyncLocalStorage<string>();

/** Marks the loop this code runs in as alive: long jobs call it while they still make progress. */
export function markLoopAlive(now = Date.now()): void {
  const name = currentLoop.getStore();
  if (name && progress.has(name)) progress.set(name, now);
}

/** Loops that are running but haven't finished a pass (or marked themselves alive) for `maximumAgeMs`. */
export function stalledLoops(maximumAgeMs: number, now = Date.now()): string[] {
  return [...progress].filter(([, at]) => now - at > maximumAgeMs).map(([name]) => name);
}

/** For tests. */
export function resetLoopProgress(): void {
  progress.clear();
}

const maximumFailureBackoffMs = 5 * 60_000;

/**
 * Runs `pass` until `signal` aborts. A pass returns whether there may be more work right away;
 * otherwise the loop waits `idleMs` ("stop" ends the loop). A pass that throws is logged (as `failureEvent`) and the
 * loop waits (doubling from `failureBackoffMs`, at most five minutes) before trying again, so one
 * database error never ends it. With `once`, it stops when a pass finds nothing more to do, and a
 * failed pass is thrown.
 */
export async function runWorkerLoop(
  name: string,
  { once = false, signal, idleMs, failureBackoffMs = 5_000, failureEvent = "worker.loop_failed" }: { once?: boolean; signal?: AbortSignal; idleMs: number; failureBackoffMs?: number; failureEvent?: string },
  pass: () => Promise<boolean | "stop">,
): Promise<void> {
  await currentLoop.run(name, async () => {
    progress.set(name, Date.now());
    let failures = 0;
    try {
      while (!signal?.aborted) {
        let more: boolean | "stop";
        try {
          more = await pass();
          failures = 0;
        } catch (error) {
          failures += 1;
          progress.set(name, Date.now());
          log("error", failureEvent, { loop: name, failures }, error);
          if (once) throw error;
          await idle(Math.min(maximumFailureBackoffMs, failureBackoffMs * 2 ** (failures - 1)), signal);
          continue;
        }
        progress.set(name, Date.now());
        if (more === "stop") break;
        if (more) continue;
        if (once) break;
        await idle(idleMs, signal);
      }
    } finally {
      progress.delete(name);
    }
  });
}
