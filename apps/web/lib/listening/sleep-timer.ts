/**
 * The sleep timer: stop listening after some minutes, at the end of the paragraph, or at the end
 * of the article (without going on to the next one in the queue). Timed stops fade the voice out
 * over their last ten seconds. Deadlines are wall-clock times, checked on every tick, so a
 * background tab whose timers are throttled still stops on time.
 */
export type SleepChoice = { kind: "minutes"; minutes: number } | { kind: "paragraph" } | { kind: "article" };

export const sleepMinutes = [15, 30, 45, 60] as const;
export const fadeMs = 10_000;
const tickMs = 250;

export type Clock = {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type SleepTimerEvents = {
  /** The volume to play at, from 1 down to 0 while fading. */
  onVolume(volume: number): void;
  /** Time is up: pause. */
  onExpire(): void;
};

export class SleepTimer {
  readonly choice: SleepChoice;
  private readonly deadline: number | null;
  private handle: unknown = null;
  private done = false;

  constructor(choice: SleepChoice, private readonly events: SleepTimerEvents, private readonly clock: Clock = systemClock) {
    this.choice = choice;
    this.deadline = choice.kind === "minutes" ? clock.now() + choice.minutes * 60_000 : null;
    if (this.deadline !== null) this.schedule();
  }

  /** Milliseconds left for a timed stop; null for the paragraph and article choices. */
  remainingMs(): number | null {
    return this.deadline === null ? null : Math.max(0, this.deadline - this.clock.now());
  }

  /** Whether listening should stop where a paragraph ends. */
  stopsAtParagraphEnd(): boolean {
    return !this.done && this.choice.kind === "paragraph";
  }

  /** Whether listening should stop where the article ends, instead of going on in the queue. */
  stopsAtArticleEnd(): boolean {
    return !this.done && (this.choice.kind === "article" || this.choice.kind === "paragraph");
  }

  /** The paragraph or article ended and the player stopped for it. */
  finish(): void {
    this.cancel();
  }

  cancel(): void {
    this.done = true;
    if (this.handle !== null) this.clock.clearTimeout(this.handle);
    this.handle = null;
  }

  get active(): boolean {
    return !this.done;
  }

  private schedule(): void {
    if (this.done || this.deadline === null) return;
    const left = this.deadline - this.clock.now();
    if (left <= 0) {
      this.done = true;
      this.handle = null;
      this.events.onVolume(0);
      this.events.onExpire();
      return;
    }
    if (left <= fadeMs) this.events.onVolume(left / fadeMs);
    // Sleep until the fade starts, then tick through it.
    const wait = left > fadeMs ? left - fadeMs : Math.min(tickMs, left);
    this.handle = this.clock.setTimeout(() => this.schedule(), wait);
  }
}
