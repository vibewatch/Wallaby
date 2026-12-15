import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * The request an API call is serving, so log lines and error bodies can name it. A client may
 * send its own `X-Request-Id` (8 to 64 letters, digits, or hyphens) to match its logs with the
 * server's; anything else is replaced with a new id.
 */
export type RequestContext = { requestId: string };

export const requestIdHeader = "X-Request-Id";

const storage = new AsyncLocalStorage<RequestContext>();

const requestIdPattern = /^[A-Za-z0-9-]{8,64}$/;

/** The client's request id when it is well-formed, else null. */
export function parseRequestId(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && requestIdPattern.test(trimmed) ? trimmed : null;
}

/** The request id to use for a request: the client's, when valid, or a new one. */
export function requestIdFor(request: Request): string {
  return parseRequestId(request.headers.get(requestIdHeader)) ?? randomUUID();
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export function runWithRequestContext<T>(context: RequestContext, task: () => T): T {
  return storage.run(context, task);
}
