import { parseEntryUrl } from "@wallaby/shared";

export type Connection = { baseUrl: string; token: string };
export type SavedEntry = { id: string; title: string; tags: string[]; archived: boolean; starred: boolean; incomplete: boolean };
export type EntryChanges = { title: string; tags: string[]; archived: boolean; starred: boolean };

export function instanceUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error("Enter the full address of your Wallaby instance, including https://."); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Use HTTPS for your instance. HTTP is allowed only on localhost for development.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Use an instance address without credentials, a query, or a fragment.");
  }
  return url.toString().replace(/\/+$/, "");
}

export function connectionInput(value: unknown): Connection {
  if (!value || typeof value !== "object" || !("baseUrl" in value) || typeof value.baseUrl !== "string" ||
    !("token" in value) || typeof value.token !== "string") {
    throw new Error("Enter your instance address and API token in extension settings.");
  }
  const token = value.token.trim();
  if (!token || token.length > 4096 || /\s/.test(token)) throw new Error("Enter a valid API token from Wallaby Settings.");
  return { baseUrl: instanceUrl(value.baseUrl), token };
}

export function hostPermission(baseUrl: string): string {
  const url = new URL(instanceUrl(baseUrl));
  // WebExtension host permissions cover every port on the granted hostname.
  return `${url.protocol}//${url.hostname}/*`;
}

export function articleUrl(value: string): string {
  if (!/^https?:\/\//i.test(value)) throw new Error("Open a web article first. Browser settings, files, and extension pages cannot be saved.");
  return parseEntryUrl(value).toString();
}

export function tagLabels(value: string): string[] {
  return [...new Set(value.split(",").map((tag) => tag.trim()).filter(Boolean))];
}

export function savedEntry(value: unknown): SavedEntry {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
    !("title" in value) || typeof value.title !== "string" || !("tags" in value) || !Array.isArray(value.tags) ||
    !value.tags.every((tag: unknown) => typeof tag === "string")) {
    throw new Error("Your instance returned an invalid article. Check that this is a supported Wallaby server.");
  }
  return {
    id: value.id,
    title: value.title,
    tags: value.tags,
    archived: "archived" in value && value.archived === true,
    starred: "starred" in value && value.starred === true,
    incomplete: "extractionFailed" in value && value.extractionFailed === true,
  };
}

/** Blank fields are left out, so an untitled save keeps the extracted title. */
function entryBody(changes: EntryChanges): Partial<EntryChanges> {
  const title = changes.title.trim();
  return { ...(title ? { title } : {}), tags: changes.tags, archived: changes.archived, starred: changes.starred };
}

function listedItems(result: unknown): unknown[] {
  if (!result || typeof result !== "object" || !("items" in result) || !Array.isArray(result.items)) {
    throw new Error("This address does not expose the Wallaby API.");
  }
  return result.items;
}

export function readerUrl(baseUrl: string, id: string): string {
  return `${instanceUrl(baseUrl)}/entries/${encodeURIComponent(id)}`;
}

export class WallabyClient {
  constructor(private connection: Connection, private fetcher: typeof fetch = fetch.bind(globalThis)) {}

  /** The instance's address, which queued saves are tagged with. */
  get baseUrl(): string {
    return this.connection.baseUrl;
  }

  async request(path: string, method = "GET", body?: unknown): Promise<unknown> {
    const requestId = newRequestId();
    let response: Response;
    try {
      response = await this.fetcher(`${this.connection.baseUrl}/api/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.connection.token}`,
          Accept: "application/json",
          "X-Request-Id": requestId,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      throw new ApiError("Could not reach your instance. Check its address, certificate, and site permission. A timed-out save may have completed; reopen this popup before retrying.", null, null);
    }
    if (!response.ok) {
      // Only Wallaby's own error fields are read, never a proxy's body.
      const error = await response.json().then(wallabyError, () => null);
      const id = error?.requestId ?? validRequestId(response.headers.get("X-Request-Id"));
      const fail = (message: string) => new ApiError(`${message}${id ? ` (request ${id})` : ""}`, response.status, id);
      if (response.status === 401) throw fail("Your API token was rejected or revoked. Reconnect in extension settings.");
      if (response.status === 403) throw fail("Your instance denied access. Check your token and reverse proxy.");
      // The page answered with an error, so nothing was saved.
      if (response.status === 422 && error?.code === "page_unavailable" && error.message) throw fail(error.message);
      throw fail(`Your instance returned HTTP ${response.status}. Please retry when it is available.`);
    }
    if (response.status === 204) return null;
    try { return await response.json(); }
    catch { throw new Error("Your instance did not return JSON. Check its address and reverse proxy."); }
  }

  async verify(): Promise<void> {
    listedItems(await this.request("entries?perPage=1"));
  }

  async find(url: string): Promise<SavedEntry | null> {
    const [match] = listedItems(await this.request(`entries?url=${encodeURIComponent(articleUrl(url))}`));
    return match === undefined ? null : savedEntry(match);
  }

  async tags(): Promise<string[]> {
    const result = await this.request("tags");
    if (!Array.isArray(result)) throw new Error("Your instance returned an invalid tag list.");
    return result.map((tag: unknown) => {
      if (!tag || typeof tag !== "object" || !("label" in tag) || typeof tag.label !== "string") throw new Error("Your instance returned an invalid tag.");
      return tag.label;
    });
  }

  async save(url: string, changes?: EntryChanges, content?: string): Promise<SavedEntry> {
    return savedEntry(await this.request("entries", "POST", { url: articleUrl(url), ...(changes ? entryBody(changes) : {}), ...(content ? { content } : {}) }));
  }

  async update(id: string, changes: EntryChanges): Promise<SavedEntry> {
    return savedEntry(await this.request(`entries/${encodeURIComponent(id)}`, "PATCH", entryBody(changes)));
  }

  async remove(id: string): Promise<void> {
    await this.request(`entries/${encodeURIComponent(id)}`, "DELETE");
  }
}

/** A failed request: `status` is null when the instance could not be reached at all. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number | null, readonly requestId: string | null) {
    super(message);
    this.name = "ApiError";
  }

  /** The instance was unreachable, overloaded, or briefly down: the same request may succeed later. */
  get retryable(): boolean {
    return this.status === null || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

/** A random id per request, which the server logs and echoes, so a reported failure can be found. */
export function newRequestId(): string {
  return crypto.randomUUID();
}

function validRequestId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : null;
}

/** Wallaby's error fields from a failed response's JSON body; messages are trimmed and capped. */
function wallabyError(body: unknown): { code: string | null; message: string | null; requestId: string | null } | null {
  if (!body || typeof body !== "object" || !("error" in body)) return null;
  const error = body.error;
  if (!error || typeof error !== "object") return null;
  return {
    code: "code" in error && typeof error.code === "string" ? error.code : null,
    message: "message" in error && typeof error.message === "string" && error.message.trim() ? error.message.trim().slice(0, 300) : null,
    requestId: "requestId" in error ? validRequestId(error.requestId) : null,
  };
}
