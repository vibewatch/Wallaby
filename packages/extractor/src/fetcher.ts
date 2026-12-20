import type { ArchivedCopy, Fetcher, FetchRequestOptions, FetchResult, HeadersRecord } from "./types";
import { publicDispatcher } from "./public-dispatcher";
import { assertPublicUrl } from "./url";
import { BOT_CHALLENGE_STATUSES, looksLikeBotChallenge, SEARCH_BOT_PROFILES } from "./bot-profiles";
import { renderViaBrowser, type RenderOptions } from "./browser";

export interface HttpFetcherOptions {
  maxRedirects: number;
  maxResponseBytes: number;
  requestTimeoutMs: number;
  userAgent: string;
  defaultReferer?: string;
  rewriteUrl?: Record<string, Record<string, string>>;
  userAgents?: Record<string, string>;
  // When true, a bot-challenged GET is retried with rotating search-bot /
  // browser request profiles before failing. Defaults to off.
  botProfiles?: boolean;
  // When true, a still-challenged GET is finally rendered in a headless browser.
  // Requires the optional `playwright` dependency. Defaults to off.
  browserRender?: boolean;
  // When true, a page the origin refuses, has removed, or cannot serve is read
  // from its latest Internet Archive snapshot instead. Defaults to off.
  archiveFallback?: boolean;
  // Least time between two archive lookups from this process, in milliseconds (default 1000).
  archiveSpacingMs?: number;
  // Overrides "now" for the archive snapshot timestamp; for tests.
  now?: () => Date;
  // Attempts after a transient network failure (default 1); 0 disables retrying.
  transientRetries?: number;
  // Pause before a retry, in milliseconds (default 750).
  retryDelayMs?: number;
  // Injectable browser render hook (defaults to the Playwright renderer); lets
  // tests exercise the fallback without launching real Chromium.
  render?: (url: URL, timeoutMs: number, options?: RenderOptions) => Promise<{ status: number; html: string }>;
}

/** Raised when a fetch ends on a bot-challenge status, so the fallback chain can catch it. */
export class FetchHttpError extends Error {
  constructor(readonly status: number, readonly url: string) {
    super(`Request to "${url}" failed with status ${status}`);
    this.name = "FetchHttpError";
  }
}

// Mirrors HttpClientConfig::$rewrite_url defaults.
const defaultRewriteUrl: Record<string, Record<string, string>> = {
  "docs.google.com": { "/Doc?": "/View?" },
  "tnr.com": { "tnr.com/article/": "tnr.com/print/article/" },
  ".m.wikipedia.org": { ".m.wikipedia.org": ".wikipedia.org" },
  "m.vanityfair.com": { "m.vanityfair.com": "www.vanityfair.com" },
};

const defaultReferer = "http://www.google.co.uk/url?sa=t&source=web&cd=1";

const transientCodes = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

// The origin is gone or cannot serve the page: its domain no longer resolves, nothing answers, or
// its certificate is broken. The archive's copy, fetched from the archive over valid TLS, may still exist.
const unreachableCodes = new Set([
  ...transientCodes,
  "ENOTFOUND", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH",
  "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
]);

/**
 * Statuses that mean the origin cannot serve the page: it was removed (404, 410), or the server or the
 * proxy in front of it is failing (500, 502, 504, and Cloudflare's 520–530 origin errors). 503 is a
 * challenge status, handled with the refusals.
 */
const UNSERVED_STATUSES = new Set([404, 410, 500, 502, 504, 520, 521, 522, 523, 524, 525, 526, 530]);

const ARCHIVE_HOST = "web.archive.org";

/**
 * The archive is a shared, rate-limited public service, and an import can fail over thousands of
 * links at once. Lookups from this process start at most once per spacing interval, and after the
 * archive answers 429 none are made until its Retry-After (or a minute) has passed.
 */
const archiveGate = { queue: Promise.resolve(), nextStart: 0, pausedUntil: 0 };

async function waitForArchiveTurn(spacingMs: number): Promise<boolean> {
  const turn = archiveGate.queue.then(async () => {
    const wait = archiveGate.nextStart - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    archiveGate.nextStart = Date.now() + spacingMs;
  });
  archiveGate.queue = turn.catch(() => undefined);
  await turn;
  return Date.now() >= archiveGate.pausedUntil;
}

function pauseArchive(retryAfter: string | undefined): void {
  const seconds = Number(retryAfter);
  const until = Number.isFinite(seconds) && seconds > 0 ? Date.now() + Math.min(seconds, 3_600) * 1_000 : Date.parse(retryAfter ?? "");
  archiveGate.pausedUntil = Number.isFinite(until) && until > Date.now() ? Math.min(until, Date.now() + 3_600_000) : Date.now() + 60_000;
}

/** Forgets archive pacing between tests. */
export function resetArchiveGate(): void {
  archiveGate.queue = Promise.resolve();
  archiveGate.nextStart = 0;
  archiveGate.pausedUntil = 0;
}

/** Finds a timeout or one of `codes` anywhere in the cause chain. */
function hasNetworkCode(error: unknown, codes: Set<string>, timeouts = true): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    if (typeof current !== "object") return false;
    const { name, code, cause } = current as { name?: string; code?: string; cause?: unknown };
    if ((timeouts && name === "TimeoutError") || (code && codes.has(code))) return true;
    current = cause;
  }
  return false;
}

/** A failure worth one more attempt: a timeout or a connection-level error, found anywhere in the cause chain. */
function isTransientNetworkError(error: unknown): boolean {
  return hasNetworkCode(error, transientCodes);
}

/** A body the server compressed incorrectly, such as gzip followed by trailing text, which browsers tolerate. */
function isDecompressionError(error: unknown): boolean {
  return hasNetworkCode(error, new Set(["Z_DATA_ERROR", "Z_BUF_ERROR", "ERR_BROTLI_DECOMPRESSION_FAILED"]), false);
}

export class HttpFetcher implements Fetcher {
  constructor(private readonly options: HttpFetcherOptions) {}

  async fetch(url: URL, headers: HeadersRecord = {}, request: FetchRequestOptions = {}): Promise<FetchResult> {
    const cookieJar = request.cookieJar ?? new CookieJar();
    if (!request.cookieJar) {
      for (const cookie of request.cookies ?? []) cookieJar.setCookieSync(cookie, url.toString(), { ignoreError: true });
    }
    const cleanUrl = this.cleanupUrl(url);
    const baseHeaders = lowerCaseKeys(headers);

    // The fallback chain only applies to plain GET article fetches. Login POSTs and any request
    // carrying a body, cookies, or credentials go straight through unchanged.
    const method = request.method ?? "GET";
    const hasCredentials = Boolean(request.cookies?.length || cookieJar.getCookieStringSync(cleanUrl.toString()) || baseHeaders.cookie || baseHeaders.authorization);
    const plainGet = method === "GET" && !request.body && !hasCredentials;
    // A site config that names its own user-agent keeps it, so no other identity is tried; the archive
    // is still asked, with none of the site's headers.
    const chain = {
      rotate: plainGet && !baseHeaders["user-agent"] && Boolean(this.options.botProfiles || this.options.browserRender),
      archive: plainGet && Boolean(this.options.archiveFallback),
    };
    if (!chain.rotate && !chain.archive) {
      return this.request(cleanUrl, baseHeaders, request, 0, cookieJar, 0);
    }

    return this.fetchWithChain(cleanUrl, baseHeaders, request, cookieJar, chain);
  }

  // origin -> rotating search-bot/browser profiles -> headless browser render -> archived copy.
  private async fetchWithChain(url: URL, baseHeaders: HeadersRecord, request: FetchRequestOptions, cookieJar: CookieJar, chain: { rotate: boolean; archive: boolean }): Promise<FetchResult> {
    const attempts: HeadersRecord[] = [baseHeaders];
    if (chain.rotate && this.options.botProfiles) {
      for (const profile of SEARCH_BOT_PROFILES) attempts.push({ ...baseHeaders, ...lowerCaseKeys(profile.headers) });
    }

    let firstChallenge: unknown = null;
    let refusal: FetchResult | null = null;
    for (const headers of attempts) {
      try {
        const result = await this.request(url, headers, request, 0, cookieJar, 0);
        if (this.isChallengeResult(result)) {
          firstChallenge ??= new FetchHttpError(result.status || 403, url.toString());
          refusal ??= result;
          continue;
        }
        // Another identity cannot bring back a removed page or a failing server, but the archive may have kept it.
        if (chain.archive && UNSERVED_STATUSES.has(result.status)) return (await this.fromArchive(url, "unserved")) ?? result;
        return result;
      } catch (error) {
        if (chain.archive && hasNetworkCode(error, unreachableCodes)) {
          const archived = await this.fromArchive(url, "unreachable");
          if (archived) return archived;
        }
        if (!isBotChallenge(error)) throw error; // genuine SSRF rejection, timeout, network failure, etc.
        firstChallenge ??= error;
      }
    }

    let renderError: unknown;
    if (chain.rotate && this.options.browserRender) {
      const render = this.options.render ?? renderViaBrowser;
      await assertPublicUrl(url);
      try {
        const { status, html } = await render(url, this.options.requestTimeoutMs);
        if (status < 400 && !looksLikeBotChallenge(html, status)) {
          return {
            body: html,
            url: url.toString(),
            status: status || 200,
            headers: { "content-type": "text/html" },
            mimeType: "text/html",
            setCookies: request.cookieJar ? undefined : cookieJar.getCookiesSync(url.toString()).map((cookie) => cookie.cookieString()),
          };
        }
        firstChallenge ??= new FetchHttpError(status || 403, url.toString());
      } catch (error) {
        renderError = error;
      }
    }

    if (chain.archive) {
      const archived = await this.fromArchive(url, "refused");
      if (archived) return archived;
    }

    // Without the identity chain, the site's own refusal is the answer, as it is with no fallback at all.
    if (!chain.rotate && refusal) return refusal;
    throw renderError ?? firstChallenge ?? new Error(`All fetch strategies failed for ${url.toString()}`);
  }

  /**
   * The page as the Internet Archive most recently captured it, or null when it has no usable
   * capture. The `id_` form returns the captured HTML unchanged, without the archive's toolbar, so
   * the page keeps its own URL and the site's extraction rules still apply. Only the page address
   * is sent: none of the site's headers or cookies.
   */
  private async fromArchive(url: URL, reason: ArchivedCopy["reason"]): Promise<FetchResult | null> {
    if (Date.now() < archiveGate.pausedUntil || !(await waitForArchiveTurn(this.options.archiveSpacingMs ?? 1_000))) return null;
    const stamp = (this.options.now?.() ?? new Date()).toISOString().replace(/\D/g, "").slice(0, 14);
    let result: FetchResult;
    try {
      result = await this.request(new URL(`https://${ARCHIVE_HOST}/web/${stamp}id_/${url.toString()}`), {}, { method: "GET" }, 0, new CookieJar(), 0);
    } catch {
      return null;
    }
    if (result.status === 429) {
      pauseArchive(result.headers["retry-after"]);
      return null;
    }
    const snapshot = new URL(result.url);
    if (snapshot.hostname !== ARCHIVE_HOST || result.status >= 300 || this.isChallengeResult(result)) return null;
    // A capture of a redirect to the site's home page is not the article.
    const captured = /^\/web\/(\d{14})id_\/(.+)$/.exec(snapshot.pathname + snapshot.search);
    if (!captured) return null;
    const capturedUrl = URL.canParse(captured[2]) ? new URL(captured[2]) : null;
    if (!capturedUrl || (capturedUrl.pathname.replace(/\/+$/, "") === "" && url.pathname.replace(/\/+$/, "") !== "")) return null;
    return {
      ...result,
      url: url.toString(),
      setCookies: undefined,
      archive: { url: snapshot.toString(), capturedAt: archiveTimestamp(captured[1]), reason },
    };
  }

  private isChallengeResult(result: FetchResult): boolean {
    if (BOT_CHALLENGE_STATUSES.has(result.status)) return true;
    // A 200 can still carry an interstitial challenge page.
    return Boolean(result.mimeType?.includes("html")) && looksLikeBotChallenge(result.body, result.status);
  }


  private cleanupUrl(url: URL): URL {
    let value = url.toString();
    const rewrites = { ...defaultRewriteUrl, ...this.options.rewriteUrl };
    for (const [needle, replacements] of Object.entries(rewrites)) {
      if (value.includes(needle)) {
        for (const [find, replace] of Object.entries(replacements)) value = value.split(find).join(replace);
      }
    }
    return new URL(value);
  }

  private userAgent(url: URL, headers: HeadersRecord): string {
    if (headers["user-agent"]) return headers["user-agent"];
    const agents = this.options.userAgents ?? {};
    let host = url.hostname.toLowerCase();
    if (host.startsWith("www.")) host = host.slice(4);
    const labels = host.split(".");
    const candidates = [host];
    if (labels.length > 1) candidates.push(`.${labels.slice(1).join(".")}`);
    for (const candidate of candidates) if (agents[candidate]) return agents[candidate];
    return this.options.userAgent;
  }

  private async request(
    url: URL,
    headers: HeadersRecord,
    request: FetchRequestOptions,
    redirects: number,
    cookieJar: CookieJar,
    metaRefreshes: number,
  ): Promise<FetchResult> {
    await assertPublicUrl(url);
    const cookies = cookieJar.getCookieStringSync(url.toString());

    // Each attempt gets its own timeout signal.
    const send = () => fetch(url, {
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain,application/pdf,image/*;q=0.8,*/*;q=0.5",
        "accept-language": "en,*;q=0.5",
        "user-agent": this.userAgent(url, headers),
        referer: this.options.defaultReferer ?? defaultReferer,
        ...(cookies ? { cookie: cookies } : {}),
        ...headers,
      },
      method: request.method ?? "GET",
      body: request.method === "POST" ? request.body : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(this.options.requestTimeoutMs),
      dispatcher: publicDispatcher(),
    } as RequestInit);

    // Connections that reset, hang, or time out often succeed a moment later. A login POST is never
    // replayed, and neither is a connection the public-address guard refused.
    let response: Response;
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await send();
        break;
      } catch (error) {
        if (request.method === "POST" || attempt >= (this.options.transientRetries ?? 1) || !isTransientNetworkError(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs ?? 750));
      }
    }

    const responseCookies = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const cookie of responseCookies) cookieJar.setCookieSync(cookie, url.toString(), { ignoreError: true });

    // A conditional request (If-None-Match, If-Modified-Since) answered "not modified": there is no body to read.
    if (response.status === 304) {
      await response.body?.cancel();
      return {
        body: "",
        bytes: new Uint8Array(),
        url: url.toString(),
        status: 304,
        headers: Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase() !== "set-cookie")),
        mimeType: null,
        setCookies: request.cookieJar ? undefined : cookieJar.getCookiesSync(url.toString()).map((cookie) => cookie.cookieString()),
      };
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect response ${response.status} did not include a Location header`);
      if (redirects >= this.options.maxRedirects) throw new Error("Too many redirects while fetching article");
      const preservePost = response.status === 307 || response.status === 308;
      const target = this.cleanupUrl(new URL(location, url));
      if (preservePost && request.method === "POST" && request.body && target.origin !== url.origin) {
        throw new Error("Refusing to forward a POST body across origins");
      }
      return this.request(
        target,
        redirectHeaders(headers, url, target),
        preservePost ? request : { ...request, method: "GET", body: undefined },
        redirects + 1,
        cookieJar,
        metaRefreshes,
      );
    }

    // HTTP `Refresh` header behaves like a client-side redirect.
    const refresh = response.headers.get("refresh");
    const refreshUrl = refresh ? /[0-9];\s*url=["']?([^"'>]+)/i.exec(refresh)?.[1] : undefined;
    if (refreshUrl && metaRefreshes < this.options.maxRedirects) {
      await response.body?.cancel();
      const target = this.cleanupUrl(new URL(refreshUrl.replace(/&amp;/g, "&"), url));
      return this.request(target, redirectHeaders(headers, url, target), { ...request, method: "GET", body: undefined }, redirects, cookieJar, metaRefreshes + 1);
    }

    const declaredLength = Number(response.headers.get("content-length") ?? 0);
    if (declaredLength > this.options.maxResponseBytes) throw new Error("Article response is larger than the configured limit");
    if (!response.body) throw new Error("Article response did not include a body");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch (error) {
        // Some servers append text after a gzip stream; browsers ignore it, but the decoder rejects the
        // whole body. Asking once for an uncompressed response gets the same page.
        if (isDecompressionError(error) && headers["accept-encoding"] !== "identity" && request.method !== "POST") {
          return this.request(url, { ...headers, "accept-encoding": "identity" }, request, redirects, cookieJar, metaRefreshes);
        }
        throw error;
      }
      const { done, value } = read;
      if (done) break;
      size += value.byteLength;
      if (size > this.options.maxResponseBytes) {
        await reader.cancel();
        throw new Error("Article response is larger than the configured limit");
      }
      chunks.push(value);
    }

    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }

    const contentType = response.headers.get("content-type") ?? "";
    const mimeType = contentType.split(";", 1)[0].trim().toLowerCase() || null;
    const responseUrl = response.url || url.toString();

    // Meta-refresh redirect embedded in HTML (e.g. <meta http-equiv="refresh" content="0;url=...">).
    if (mimeType && mimeType.includes("html") && metaRefreshes < this.options.maxRedirects && !responseUrl.includes("_escaped_fragment_")) {
      const head = decodeBody(bytes.slice(0, 50_000), contentType);
      const metaRefresh = findMetaRefreshUrl(head, new URL(responseUrl));
      if (metaRefresh) {
        const target = this.cleanupUrl(metaRefresh);
        return this.request(target, redirectHeaders(headers, url, target), { ...request, method: "GET", body: undefined }, redirects, cookieJar, metaRefreshes + 1);
      }
    }

    return {
      body: decodeBody(bytes, contentType),
      bytes,
      url: removeTrackers(responseUrl),
      status: response.status,
      headers: Object.fromEntries([...response.headers.entries()].filter(([name]) => name.toLowerCase() !== "set-cookie")),
      mimeType,
      setCookies: request.cookieJar ? undefined : cookieJar.getCookiesSync(responseUrl).map((cookie) => cookie.cookieString()),
    };
  }
}

/** A Wayback Machine timestamp (YYYYMMDDhhmmss, UTC) as ISO 8601. */
function archiveTimestamp(stamp: string): string | null {
  const [, year, month, day, hour, minute, second] = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(stamp) ?? [];
  if (!year) return null;
  const date = new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function lowerCaseKeys(headers: HeadersRecord): HeadersRecord {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
}

function redirectHeaders(headers: HeadersRecord, source: URL, target: URL): HeadersRecord {
  if (source.origin === target.origin) return headers;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !["authorization", "proxy-authorization", "cookie"].includes(name.toLowerCase())));
}

function isBotChallenge(error: unknown): boolean {
  return error instanceof FetchHttpError && BOT_CHALLENGE_STATUSES.has(error.status);
}

function findMetaRefreshUrl(html: string, base: URL): URL | null {
  const match =
    /<meta\s+http-equiv=["']?refresh["']?\s+content=["']?[0-9];\s*url=["']?([^"'>]+)/i.exec(html) ??
    /<meta\s+content=["']?[0-9];\s*url=["']?([^"'>]+)["']?\s+http-equiv=["']?refresh/i.exec(html);
  if (!match) return null;
  try {
    return new URL(match[1].replace(/&amp;/g, "&").trim(), base);
  } catch {
    return null;
  }
}

// Mirror HttpClient::removeTrackersFromUrl — strip utm_*/mtm_* params and xtor=RSS fragment.
export function removeTrackers(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl.replace(/&amp;/g, "&"));
  } catch {
    return rawUrl;
  }
  if (url.search) {
    const kept = [...url.searchParams.entries()].filter(([key]) => !key.startsWith("utm_") && !key.startsWith("mtm_"));
    url.search = "";
    for (const [key, value] of kept) url.searchParams.append(key, value);
  }
  if (url.hash.includes("xtor=RSS")) url.hash = "";
  return url.toString();
}

export function decodeBody(bytes: Uint8Array, contentType = ""): string {
  let charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(contentType)?.[1];
  if (!charset) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = "utf-16le";
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = "utf-16be";
    else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) charset = "utf-8";
  }
  if (!charset || charset.toLowerCase() === "none") {
    const head = new TextDecoder("windows-1252").decode(bytes.slice(0, 50_000));
    charset = /^<\?xml\s+[^>]*encoding\s*=\s*["']([^"']+)/i.exec(head)?.[1];
    if (!charset) {
      const httpEquiv = /<meta\s+http-equiv\s*=\s*["']?Content-Type["']?\s+content\s*=\s*["'][^;]+;\s*charset=["']?([^;"'>]+)/i.exec(head);
      charset = httpEquiv?.[1];
    }
    if (!charset) {
      for (const meta of head.match(/<meta\s+[^>]*>/gi) ?? []) {
        charset = /charset\s*=\s*["']?\s*([^;\s"'/>]+)/i.exec(meta)?.[1];
        if (charset) break;
      }
    }
  }
  charset = charset?.trim().toLowerCase().replace("iso-8850-1", "iso-8859-1") || "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

import { CookieJar } from "jsdom";
