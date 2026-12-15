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

export type PendingSave = { url: string; changes?: EntryChanges; content?: string; queuedAt: number };
export type FailedSave = { url: string; title: string; message: string; at: number };

/** Whether a failed save should wait for a retry rather than be reported as refused. */
export function shouldQueue(error: unknown): boolean {
  return error instanceof ApiError && error.retryable;
}

/** Whether a queued save can never go through as it is (a 4xx other than auth, timeout, or rate limit). */
function refused(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status !== null && !error.retryable && error.status !== 401 && error.status !== 403;
}

export async function pendingSaves(): Promise<PendingSave[]> {
  const stored = (await api.storage.local.get(PENDING_KEY))[PENDING_KEY];
  return Array.isArray(stored) ? stored.filter((item): item is PendingSave => Boolean(item) && typeof item === "object" && typeof item.url === "string") : [];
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
export function enqueueSave(save: Omit<PendingSave, "queuedAt">, now = Date.now()): Promise<number> {
  return serially(async () => {
    const content = save.content !== undefined && save.content.length <= PENDING_CONTENT_LIMIT ? save.content : undefined;
    const item: PendingSave = { url: save.url, ...(save.changes ? { changes: save.changes } : {}), ...(content === undefined ? {} : { content }), queuedAt: now };
    const queue = [...(await pendingSaves()).filter((pending) => pending.url !== save.url), item].slice(-PENDING_LIMIT);
    await api.storage.local.set({ [PENDING_KEY]: queue });
    if (!await api.alarms.get(RETRY_ALARM)) await api.alarms.create(RETRY_ALARM, { periodInMinutes: RETRY_MINUTES });
    return queue.length;
  });
}

/**
 * Sends the waiting saves, oldest first. A save that goes through leaves the queue; one the instance
 * refuses for good (a 4xx) leaves it with a short note. The first that fails for another reason (the
 * instance is still unreachable, or the token needs reconnecting) stops the run and stays queued.
 */
export function retryPendingSaves(client: WallabyClient, now = () => Date.now()): Promise<{ saved: number; remaining: number }> {
  return serially(async () => {
    const queue = await pendingSaves();
    let saved = 0;
    while (queue.length) {
      const item = queue[0]!;
      try {
        await client.save(item.url, item.changes, item.content);
        saved++;
      } catch (error) {
        if (!refused(error)) break;
        const notes = [{ url: item.url, title: item.changes?.title.trim() || item.url, message: error.message, at: now() }, ...await failedSaves(now())].slice(0, FAILED_LIMIT);
        await api.storage.local.set({ [FAILED_KEY]: notes });
      }
      queue.shift();
      await api.storage.local.set({ [PENDING_KEY]: queue });
    }
    if (!queue.length) {
      await api.storage.local.remove(PENDING_KEY);
      await api.alarms.clear(RETRY_ALARM);
    }
    return { saved, remaining: queue.length };
  });
}

/** Forgets every waiting save and note, when the reader disconnects. */
export function clearPendingSaves(): Promise<void> {
  return serially(async () => {
    await api.storage.local.remove([PENDING_KEY, FAILED_KEY]);
    await api.alarms.clear(RETRY_ALARM);
  });
}
