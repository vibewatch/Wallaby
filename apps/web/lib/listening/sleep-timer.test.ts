import { describe, expect, it } from "vitest";

import { SleepTimer, type Clock } from "@/lib/listening/sleep-timer";

/** A clock that only moves when the test says so, firing due timers in order. */
function fakeClock() {
  let time = 1_000_000;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const clock: Clock & { advance(ms: number): void; pending(): number } = {
    now: () => time,
    setTimeout: (callback, ms) => { const id = ++next; timers.set(id, { at: time + ms, callback }); return id; },
    clearTimeout: (handle) => { timers.delete(handle as number); },
    advance(ms: number) {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].callback();
      }
      time = end;
    },
    pending: () => timers.size,
  };
  return clock;
}

function recorder() {
  const volumes: number[] = [];
  let expired = 0;
  return { volumes, expired: () => expired, events: { onVolume: (volume: number) => volumes.push(volume), onExpire: () => { expired += 1; } } };
}

describe("sleep timer", () => {
  it("fades out over the last ten seconds and then stops", () => {
    const clock = fakeClock();
    const record = recorder();
    const timer = new SleepTimer({ kind: "minutes", minutes: 15 }, record.events, clock);
    expect(timer.remainingMs()).toBe(15 * 60_000);

    clock.advance(15 * 60_000 - 10_001);
    expect(record.volumes).toEqual([]);
    expect(record.expired()).toBe(0);

    clock.advance(5_001);
    expect(record.volumes.length).toBeGreaterThan(10);
    const last = record.volumes.at(-1)!;
    expect(last).toBeGreaterThan(0.45);
    expect(last).toBeLessThanOrEqual(0.5);
    // The fade only goes down.
    expect([...record.volumes].sort((a, b) => b - a)).toEqual(record.volumes);

    clock.advance(5_000);
    expect(record.volumes.at(-1)).toBe(0);
    expect(record.expired()).toBe(1);
    expect(timer.active).toBe(false);
    expect(clock.pending()).toBe(0);
    clock.advance(60_000);
    expect(record.expired()).toBe(1);
  });

  it("stops on time when the tab's timers were held back", () => {
    const clock = fakeClock();
    const record = recorder();
    new SleepTimer({ kind: "minutes", minutes: 30 }, record.events, clock);
    // A throttled tab: the wake-up fires late, after the deadline has passed.
    const late = clock.now() + 31 * 60_000;
    clock.advance(31 * 60_000);
    expect(clock.now()).toBe(late);
    expect(record.expired()).toBe(1);
  });

  it("can be cancelled, and starts over when set again", () => {
    const clock = fakeClock();
    const record = recorder();
    const first = new SleepTimer({ kind: "minutes", minutes: 15 }, record.events, clock);
    clock.advance(10 * 60_000);
    first.cancel();
    const second = new SleepTimer({ kind: "minutes", minutes: 15 }, record.events, clock);
    clock.advance(10 * 60_000);
    expect(record.expired()).toBe(0);
    expect(second.remainingMs()).toBe(5 * 60_000);
    clock.advance(5 * 60_000);
    expect(record.expired()).toBe(1);
  });

  it("stops at the end of the paragraph or the article without a clock", () => {
    const clock = fakeClock();
    const record = recorder();
    const paragraph = new SleepTimer({ kind: "paragraph" }, record.events, clock);
    expect(paragraph.remainingMs()).toBeNull();
    expect(paragraph.stopsAtParagraphEnd()).toBe(true);
    paragraph.finish();
    expect(paragraph.stopsAtParagraphEnd()).toBe(false);

    const article = new SleepTimer({ kind: "article" }, record.events, clock);
    expect(article.stopsAtParagraphEnd()).toBe(false);
    // The end of the article is not a reason to go on to the next one in the queue.
    expect(article.stopsAtArticleEnd()).toBe(true);
    clock.advance(24 * 3_600_000);
    expect(record.expired()).toBe(0);
    expect(clock.pending()).toBe(0);
  });
});
