import { getEventListeners } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { jobDuration, jobsFinished, registry } from "@/lib/metrics";
import { idle, markLoopAlive, resetLoopProgress, runWorkerLoop, stalledLoops, trackJob } from "@/lib/worker-jobs";

afterEach(() => {
  vi.restoreAllMocks();
  registry.reset();
  resetLoopProgress();
});

describe("worker loops", () => {
  it("keep running after a pass fails, logging it and backing off", async () => {
    const controller = new AbortController();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let passes = 0;
    await runWorkerLoop("test", { signal: controller.signal, idleMs: 1, failureBackoffMs: 1 }, async () => {
      passes += 1;
      if (passes === 1) throw new Error("database is locked");
      if (passes === 3) controller.abort();
      return false;
    });
    expect(passes).toBe(3);
    const line = JSON.parse(String(error.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(line).toMatchObject({ level: "error", event: "worker.loop_failed", loop: "test", failures: 1 });
  });

  it("run again at once while a pass says there is more, and stop when told", async () => {
    const results: (boolean | "stop")[] = [true, true, "stop"];
    let passes = 0;
    await runWorkerLoop("test", { idleMs: 60_000 }, async () => results[passes++]!);
    expect(passes).toBe(3);
  });

  it("wait without leaving an abort listener behind", async () => {
    const controller = new AbortController();
    for (let index = 0; index < 20; index += 1) await idle(1, controller.signal);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    const waiting = idle(60_000, controller.signal);
    controller.abort();
    await expect(waiting).resolves.toBeUndefined();
  });

  it("report a loop that has made no progress for too long, until it marks itself alive", async () => {
    const controller = new AbortController();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let alive!: () => void;
    const running = runWorkerLoop("slow", { signal: controller.signal, idleMs: 1 }, async () => {
      alive = () => markLoopAlive();
      await blocked;
      controller.abort();
      return false;
    });
    await vi.waitFor(() => expect(alive).toBeTypeOf("function"));
    expect(stalledLoops(10 * 60_000)).toEqual([]);
    expect(stalledLoops(10 * 60_000, Date.now() + 11 * 60_000)).toEqual(["slow"]);
    alive();
    expect(stalledLoops(10 * 60_000, Date.now() + 9 * 60_000)).toEqual([]);
    release();
    await running;
    expect(stalledLoops(0, Date.now() + 60_000)).toEqual([]);
  });
});

describe("tracked jobs", () => {
  it("count each job by kind and outcome, and how long it took", async () => {
    await trackJob("feed_check", {}, async () => 3);
    await trackJob("import_batch", {}, async () => null, () => "retried");
    await expect(trackJob("ai_artifact", {}, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await trackJob("speech_plan", {}, async () => 0, () => null);

    expect(jobsFinished.get({ kind: "feed_check", outcome: "succeeded" })).toBe(1);
    expect(jobsFinished.get({ kind: "import_batch", outcome: "retried" })).toBe(1);
    expect(jobsFinished.get({ kind: "ai_artifact", outcome: "failed" })).toBe(1);
    expect(jobsFinished.get({ kind: "speech_plan", outcome: "succeeded" })).toBe(0);
    expect(await registry.render()).toMatch(/wallaby_job_duration_seconds_count\{kind="feed_check"\} 1/);
    expect(jobDuration).toBeDefined();
  });
});
