import { systemClock, type Clock } from "@/lib/listening/sleep-timer";

/**
 * Sends the latest value at most once per interval, and whatever is left when flushed (on pause,
 * or when the page is left). Used for the listening position, reported as each paragraph starts.
 */
export class Throttle<T> {
  private latest: { value: T } | null = null;
  private lastSent = -Infinity;
  private handle: unknown = null;

  constructor(private readonly send: (value: T, leaving: boolean) => void, private readonly intervalMs = 5_000, private readonly clock: Clock = systemClock) {}

  update(value: T): void {
    this.latest = { value };
    if (this.handle !== null) return;
    const wait = this.lastSent + this.intervalMs - this.clock.now();
    if (wait <= 0) this.flush();
    else this.handle = this.clock.setTimeout(() => { this.handle = null; this.flush(); }, wait);
  }

  /** Sends the pending value now, if there is one. */
  flush(leaving = false): void {
    if (this.handle !== null) { this.clock.clearTimeout(this.handle); this.handle = null; }
    if (!this.latest) return;
    const { value } = this.latest;
    this.latest = null;
    this.lastSent = this.clock.now();
    this.send(value, leaving);
  }

  /** Drops anything pending without sending it. */
  cancel(): void {
    if (this.handle !== null) this.clock.clearTimeout(this.handle);
    this.handle = null;
    this.latest = null;
  }
}
