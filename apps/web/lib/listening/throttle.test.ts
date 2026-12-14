import { describe, expect, it } from "vitest";

import type { Clock } from "@/lib/listening/sleep-timer";
import { Throttle } from "@/lib/listening/throttle";

function manualClock() {
  let time = 0;
  const timers: { at: number; callback: () => void; id: number }[] = [];
  let next = 0;
  return {
    now: () => time,
    setTimeout: (callback: () => void, ms: number) => { timers.push({ at: time + ms, callback, id: ++next }); return next; },
    clearTimeout: (handle: unknown) => { const index = timers.findIndex((timer) => timer.id === handle); if (index >= 0) timers.splice(index, 1); },
    advance(ms: number) {
      time += ms;
      for (const timer of timers.filter((item) => item.at <= time)) { timers.splice(timers.indexOf(timer), 1); timer.callback(); }
    },
  } satisfies Clock & { advance(ms: number): void };
}

describe("throttled reports", () => {
  it("sends at most once per interval, keeping the latest value", () => {
    const clock = manualClock();
    const sent: [number, boolean][] = [];
    const throttle = new Throttle<number>((value, leaving) => sent.push([value, leaving]), 5_000, clock);
    throttle.update(1);
    expect(sent).toEqual([[1, false]]);
    clock.advance(1_000);
    throttle.update(2);
    throttle.update(3);
    expect(sent).toHaveLength(1);
    clock.advance(4_000);
    expect(sent).toEqual([[1, false], [3, false]]);
    clock.advance(10_000);
    expect(sent).toHaveLength(2);
  });

  it("sends what is pending when flushed, and nothing twice", () => {
    const clock = manualClock();
    const sent: [number, boolean][] = [];
    const throttle = new Throttle<number>((value, leaving) => sent.push([value, leaving]), 5_000, clock);
    throttle.update(1);
    throttle.update(2);
    throttle.flush(true);
    expect(sent).toEqual([[1, false], [2, true]]);
    clock.advance(10_000);
    throttle.flush();
    expect(sent).toHaveLength(2);
    throttle.update(3);
    throttle.cancel();
    clock.advance(10_000);
    expect(sent).toHaveLength(3);
  });
});
