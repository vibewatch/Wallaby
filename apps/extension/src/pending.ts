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

/**
 * The waiting saves. Ones queued by an earlier version, before saves recorded their instance and
 * attempts, have an empty `instance` (sent to whichever instance is connected, as they were then)
 * and no attempts yet.
 */
export async function pendingSaves(): Promise<PendingSave[]> {
  const stored = (await api.storage.local.get(PENDING_KEY))[PENDING_KEY];
  if (!Array.isArray(stored)) return [];
  return stored
    .filter((item): item is Partial<PendingSave> & { url: string; queuedAt: number } =>
      Boolean(item) && typeof item === "object" && typeof item.url === "string" && typeof item.queuedAt === "number")
    .map((item) => ({ ...item, instance: typeof item.instance === "string" ? item.instance : "", attempts: typeof item.attempts === "number" ? item.attempts : 0 }));
}

/** Whether a waiting save goes to `instance`. */
function madeFor(item: PendingSave, instance: string): boolean {
  return item.instance === instance || item.instance === "";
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
export function enqueueSave(save: Omit<PendingSave, "queuedAt" | "attempts">, now = Date.now()): Promise<number> {
  return serially(async () => {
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

/**
 * Sends the waiting saves made for the client's instance, oldest first; saves made for another
 * instance are dropped. A save that goes through leaves the queue; one the instance refuses for good
 * (a 4xx) leaves it with a short note. One the instance answers with a retryable error (5xx, 408,
 * 429) stays for the next run, but no longer than `PENDING_ATTEMPTS` answers or `PENDING_DAYS`
 * days, after which it leaves with a note too, so one broken page can't hold the queue for ever.
 * The run moves past it to the next save. It stops, keeping the rest, at the first save that
 * can't reach the instance or whose token needs reconnecting: the others would fail the same way.
 */
export function retryPendingSaves(client: WallabyClient, now = () => Date.now()): Promise<{ saved: number; remaining: number }> {
  return serially(async () => {
    const queue = (await pendingSaves()).filter((item) => madeFor(item, client.baseUrl)).map((item) => ({ ...item, instance: client.baseUrl }));
    const kept: PendingSave[] = [];
    const note = async (item: PendingSave, message: string) => {
      const notes = [{ url: item.url, title: item.changes?.title.trim() || item.url, message, at: now() }, ...await failedSaves(now())].slice(0, FAILED_LIMIT);
      await api.storage.local.set({ [FAILED_KEY]: notes });
    };
    let saved = 0;
    while (queue.length) {
      const item = queue[0]!;
      try {
        await client.save(item.url, item.changes, item.content);
        saved++;
      } catch (error) {
        if (refused(error)) await note(item, error.message);
        else if (error instanceof ApiError && error.status !== null && error.retryable) {
          const attempts = item.attempts + 1;
          if (attempts < PENDING_ATTEMPTS && now() - item.queuedAt < PENDING_DAYS * 86_400_000) kept.push({ ...item, attempts });
          else await note(item, error.message);
        } else break;
      }
      queue.shift();
      await api.storage.local.set({ [PENDING_KEY]: [...kept, ...queue] });
    }
    const remaining = [...kept, ...queue];
    if (!remaining.length) {
      await api.storage.local.remove(PENDING_KEY);
      await api.alarms.clear(RETRY_ALARM);
    } else await api.storage.local.set({ [PENDING_KEY]: remaining });
    return { saved, remaining: remaining.length };
  });
}

/**
 * Drops the waiting saves made for another instance, when the reader connects to `instance`. Saves
 * an earlier version queued count as made for `previous`, the instance connected before, if known.
 */
export function forgetOtherInstances(instance: string, previous?: string): Promise<void> {
  return serially(async () => {
    const queue = (await pendingSaves())
      .filter((item) => item.instance === instance || (item.instance === "" && (previous === undefined || previous === instance)));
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
