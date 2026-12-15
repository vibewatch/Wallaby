/**
 * Waiting in the browser for work the server does in the background (Studio artifacts, summaries,
 * translations). Checks come soon at first and then less often, stop while the tab is hidden, and
 * end when the page that wanted them goes away.
 */

/** How long to wait before check number [attempt] (from 0): 2 s at first, then 5, 10 and 20 s. */
export function pollDelay(attempt: number): number {
  if (attempt < 3) return 2_000;
  if (attempt < 6) return 5_000;
  if (attempt < 12) return 10_000;
  return 20_000;
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function aborted(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The wait was cancelled", "AbortError");
}

/** Resolves after [ms] of the page being shown: time with the tab hidden doesn't count. Rejects when [signal] aborts. */
export function visibleDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = () => { cleanup(); resolve(); };
    const onAbort = () => { cleanup(); reject(aborted(signal!)); };
    function onVisibility() {
      if (visible()) timer ??= setTimeout(finish, ms);
      else if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    }
    if (signal?.aborted) return reject(aborted(signal));
    signal?.addEventListener("abort", onAbort, { once: true });
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
  });
}

type Pending = { id: string; status: string };

const working = (artifact: Pending) => artifact.status === "queued" || artifact.status === "running";

/**
 * [current] as it is once it is no longer queued or running, checking `/api/ai/artifacts/<id>`
 * until about [budgetMs] of visible waiting has passed; then as last seen. A failed check is tried
 * again at the next one.
 */
export async function waitForArtifact<T extends Pending>(current: T, { budgetMs, signal, load = fetch }: { budgetMs: number; signal?: AbortSignal; load?: typeof fetch }): Promise<T> {
  let latest = current;
  for (let attempt = 0, waited = 0; working(latest) && waited < budgetMs; attempt += 1) {
    const delay = pollDelay(attempt);
    await visibleDelay(delay, signal);
    waited += delay;
    try {
      const response = await load(`/api/ai/artifacts/${latest.id}`, { signal });
      if (response.ok) latest = await response.json() as T;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return latest;
}
