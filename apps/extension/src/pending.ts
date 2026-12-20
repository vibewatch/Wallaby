import { ApiError, type EntryChanges, type WallabyClient } from "./api";
import { api } from "./browser";

/** Saves that could not reach the instance, oldest first, retried until they go through. */
export const PENDING_KEY = "pendingSaves";
/** Short notes about queued saves the instance refused for good, newest first. */
export const FAILED_KEY = "failedSaves";
export const RETRY_ALARM = "wallaby-retry-saves";
export const RETRY_MINUTES = 15;
/** At most this many saves wait; the oldest is dropped to make room. */
export const PENDING_LIMIT = 50;
/** Captured page content is kept for a retry only up to this many characters; larger pages are saved by address. */
export const PENDING_CONTENT_LIMIT = 50_000;
const FAILED_LIMIT = 5;
const FAILED_DAYS = 7;
/** A save the instance answers with a retryable error this many times, or for this many days, is given up with a note. */
export const PENDING_ATTEMPTS = 8;
const PENDING_DAYS = 7;

/** `instance` is the base URL the save was made for; `attempts` counts the instance's retryable errors. */
export type PendingSave = { url: string; instance: string; changes?: EntryChanges; content?: string; queuedAt: number; attempts: number };
export type FailedSave = { url: string; title: string; message: string; at: number };

/** Whether a failed save should wait for a retry rather than be reported as refused. */
export function shouldQueue(error: unknown): boolean {
  return error instanceof ApiError && error.retryable;
}

/** Whether a queued save can never go through as it is (a 4xx other than auth, timeout, or rate limit). */
function refused(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status !== null && !error.retryable && error.status !== 401 && error.status !== 403;
}

/** The waiting saves. */
export async function pendingSaves(): Promise<PendingSave[]> {
  const stored = (await api.storage.local.get(PENDING_KEY))[PENDING_KEY];
  if (!Array.isArray(stored)) return [];
  return stored.filter((item): item is PendingSave => Boolean(item) && typeof item === "object" && typeof item.url === "string" &&
    typeof item.instance === "string" && typeof item.queuedAt === "number" && typeof item.attempts === "number");
}

export async function failedSaves(now = Date.now()): Promise<FailedSave[]> {
  const stored = (await api.storage.local.get(FAILED_KEY))[FAILED_KEY];
  return Array.isArray(stored)
    ? stored.filter((item): item is FailedSave => Boolean(item) && typeof item === "object" && typeof item.url === "string" && typeof item.message === "string" &&
      typeof item.at === "number" && now - item.at < FAILED_DAYS * 86_400_000)
    : [];
}

// Queue changes run one at a time, so a retry and a new save never overwrite each other's list.
let queueTail: Promise<unknown> = Promise.resolve();
function serially<T>(operation: () => Promise<T>): Promise<T> {
  const run = queueTail.then(operation, operation);
  queueTail = run.catch(() => undefined);
  return run;
}

/** Keeps a save for later; a page already waiting is replaced by the newer save. Returns how many wait. */
export function enqueueSave(save: Omit<PendingSave, "queuedAt" | "attempts">, now = Date.now(), current = () => true): Promise<number> {
  return serially(async () => {
    if (!current()) throw new Error("The connection changed. Reconnect before saving.");
    const content = save.content !== undefined && save.content.length <= PENDING_CONTENT_LIMIT ? save.content : undefined;
    const item: PendingSave = {
      url: save.url, instance: save.instance, ...(save.changes ? { changes: save.changes } : {}), ...(content === undefined ? {} : { content }), queuedAt: now, attempts: 0,
    };
    const queue = [...(await pendingSaves()).filter((pending) => pending.url !== save.url), item].slice(-PENDING_LIMIT);
    await api.storage.local.set({ [PENDING_KEY]: queue });
    if (!await api.alarms.get(RETRY_ALARM)) await api.alarms.create(RETRY_ALARM, { periodInMinutes: RETRY_MINUTES });
    return queue.length;
  });
}

let retrying: { promise: Promise<{ saved: number; remaining: number }>; current: () => boolean } | undefined;

/**
 * Sends the waiting saves made for the client's instance, oldest first; saves made for another
 * instance are dropped. A save that goes through leaves the queue; one the instance refuses for good
 * (a 4xx) leaves it with a short note. One the instance answers with a retryable error (5xx, 408,
 * 429) stays for the next run, but no longer than `PENDING_ATTEMPTS` answers or `PENDING_DAYS`
 * days, after which it leaves with a note too, so one broken page can't hold the queue for ever.
 * The run moves past it to the next save. It stops, keeping the rest, at the first save that
 * can't reach the instance or whose token needs reconnecting: the others would fail the same way.
 */
export function retryPendingSaves(client: WallabyClient, now = () => Date.now(), current = () => true): Promise<{ saved: number; remaining: number }> {
  if (retrying?.current()) return retrying.promise;
  const run = async () => {
    const queue = await serially(async () => {
      if (!current()) return [];
      const pending = await pendingSaves();
      const queue = pending.filter((item) => item.instance === client.baseUrl);
      if (queue.length !== pending.length) {
        if (queue.length) await api.storage.local.set({ [PENDING_KEY]: queue });
        else {
          await api.storage.local.remove(PENDING_KEY);
          await api.alarms.clear(RETRY_ALARM);
        }
      }
      return queue;
    });
    let saved = 0;
    for (const item of queue) {
      if (!current()) break;
      let keep: PendingSave | undefined;
      let failure: string | undefined;
      let stop = false;
      try {
        await client.save(item.url, item.changes, item.content);
        saved++;
      } catch (error) {
        if (refused(error)) failure = error.message;
        else if (error instanceof ApiError && error.status !== null && error.retryable) {
          const attempts = item.attempts + 1;
          if (attempts < PENDING_ATTEMPTS && now() - item.queuedAt < PENDING_DAYS * 86_400_000) keep = { ...item, attempts };
          else failure = error.message;
        } else stop = true;
      }
      if (stop) break;
      await serially(async () => {
        if (!current()) return;
        const pending = await pendingSaves();
        const index = pending.findIndex((candidate) => candidate.url === item.url && candidate.instance === item.instance &&
          candidate.queuedAt === item.queuedAt && candidate.attempts === item.attempts &&
          candidate.content === item.content && JSON.stringify(candidate.changes) === JSON.stringify(item.changes));
        if (index < 0) return;
        if (failure) {
          const notes = [{ url: item.url, title: item.changes?.title.trim() || item.url, message: failure, at: now() }, ...await failedSaves(now())].slice(0, FAILED_LIMIT);
          await api.storage.local.set({ [FAILED_KEY]: notes });
        }
        if (keep) pending[index] = keep;
        else pending.splice(index, 1);
        if (pending.length) await api.storage.local.set({ [PENDING_KEY]: pending });
        else {
          await api.storage.local.remove(PENDING_KEY);
          await api.alarms.clear(RETRY_ALARM);
        }
      });
    }
    return { saved, remaining: (await pendingSaves()).length };
  };
  const promise = run().finally(() => { if (retrying?.promise === promise) retrying = undefined; });
  retrying = { promise, current };
  return promise;
}

/** Drops the waiting saves made for another instance, when the reader connects to `instance`. */
export function forgetOtherInstances(instance: string): Promise<void> {
  return serially(async () => {
    const queue = (await pendingSaves()).filter((item) => item.instance === instance);
    if (queue.length) {
      await api.storage.local.set({ [PENDING_KEY]: queue });
      return;
    }
    await api.storage.local.remove(PENDING_KEY);
    await api.alarms.clear(RETRY_ALARM);
  });
}

/** Forgets every waiting save and note, when the reader disconnects. */
export function clearPendingSaves(): Promise<void> {
  return serially(async () => {
    await api.storage.local.remove([PENDING_KEY, FAILED_KEY]);
    await api.alarms.clear(RETRY_ALARM);
  });
}
