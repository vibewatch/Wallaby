/** Automatic syncs that fail this many times in a row are reported once; fewer stay in the console. */
export const quietFailures = 3;

/**
 * Decides which failed syncs the reader is told about. A sync they started always is. Automatic
 * syncs fail quietly while offline, say, until `quietFailures` fail in a row; that is reported once,
 * and a successful sync starts the count again.
 */
export class FailureNotices {
  private streak = 0;
  private told = false;

  succeeded() {
    this.streak = 0;
    this.told = false;
  }

  /** Whether this failure gets a notice. */
  failed(manual: boolean): boolean {
    this.streak++;
    if (manual) return true;
    if (this.streak < quietFailures || this.told) return false;
    this.told = true;
    return true;
  }
}

/** A random id for a request, which the instance logs and echoes, so a reported failure can be found. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The error for an unexpected answer, naming the request so the instance's logs can find it: the
 * `error.requestId` of Wallaby's error body, else the `x-request-id` header, else the id sent.
 */
export function requestFailure(status: number, response: { json?: () => unknown; header?: string | null }, sent: string): Error {
  let body: unknown = null;
  try { body = response.json?.(); } catch { /* Not JSON: a proxy's page, say. */ }
  const error = body && typeof body === "object" && "error" in body ? (body as { error: unknown }).error : null;
  const fromBody = error && typeof error === "object" && "requestId" in error ? (error as { requestId: unknown }).requestId : null;
  const id = [fromBody, response.header, sent].find((value): value is string => typeof value === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value))!;
  return new Error(`${status === 401 ? "Wallaby didn't accept the token" : `Wallaby answered ${status}`} (request ${id})`);
}
