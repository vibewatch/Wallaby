import { afterEach, describe, expect, it, vi } from "vitest";

import { Extractor, HttpFetcher, resetArchiveGate } from "../src";

// The archive's real hostname would need DNS; every other address still goes through the real guard.
vi.mock("../src/url", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/url")>();
  return { ...actual, assertPublicUrl: async (url: URL) => (url.hostname === "web.archive.org" ? undefined : actual.assertPublicUrl(url)) };
});

const encoder = new TextEncoder();
const ORIGIN = "https://93.184.216.34";
const ARTICLE = "<!doctype html><html><body><article><h1>Kept</h1><p>The archived article text is still here.</p></article></body></html>";
const CHALLENGE = "<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing</body></html>";
const NOW = () => new Date("2026-11-30T09:00:00Z");

type Stub = { status?: number; headers?: Record<string, string>; body?: string; error?: unknown; brokenGzip?: boolean };

function makeResponse(url: string, stub: Stub) {
  const headers = new Map(Object.entries(stub.headers ?? { "content-type": "text/html" }).map(([name, value]) => [name.toLowerCase(), value]));
  return {
    status: stub.status ?? 200,
    url,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        // undici reports a gzip stream with trailing text as a Z_DATA_ERROR while the body is read.
        if (stub.brokenGzip) controller.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("incorrect header check"), { code: "Z_DATA_ERROR" }) }));
        else { controller.enqueue(encoder.encode(stub.body ?? "")); controller.close(); }
      },
    }),
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null, getSetCookie: () => [], entries: () => headers.entries() },
  };
}

function installFetch(route: (url: string, init: RequestInit) => Stub) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const url = input.toString();
    requests.push({ url, headers: init.headers as Record<string, string> });
    const stub = route(url, init);
    if (stub.error) throw stub.error;
    return makeResponse(url, stub);
  });
  return requests;
}

const snapshot = (url: string) => `https://web.archive.org/web/20240302101500id_/${url}`;

/** The archive answers the "latest" lookup with a redirect to its newest capture, as the Wayback Machine does. */
function archive(url: string, stub: Stub = { body: ARTICLE }): Stub | null {
  if (url === `https://web.archive.org/web/20261130090000id_/${ORIGIN}/story`) return { status: 302, headers: { location: snapshot(`${ORIGIN}/story`) } };
  if (url === snapshot(`${ORIGIN}/story`)) return stub;
  return null;
}

const options = { maxRedirects: 5, maxResponseBytes: 1_000_000, requestTimeoutMs: 5_000, userAgent: "test-agent/1.0", retryDelayMs: 1, archiveFallback: true, archiveSpacingMs: 0, now: NOW };

describe("HttpFetcher archive fallback", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetArchiveGate(); });

  it("reads a refused page from its latest capture, keeping the page's own address", async () => {
    const requests = installFetch((url) => archive(url) ?? { status: 403, body: CHALLENGE });
    const result = await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`), { "x-site-header": "for the site only" });
    expect(result.body).toContain("The archived article text");
    expect(result.url).toBe(`${ORIGIN}/story`);
    expect(result.archive).toEqual({ url: snapshot(`${ORIGIN}/story`), capturedAt: "2024-03-02T10:15:00.000Z", reason: "refused" });
    // The site's own headers stay with the site.
    for (const request of requests.filter(({ url }) => url.startsWith("https://web.archive.org/"))) expect(request.headers["x-site-header"]).toBeUndefined();
  });

  it("continues to the archive when browser rendering throws, preserving the render error if no capture exists", async () => {
    const error = new Error("Chromium could not launch");
    const render = vi.fn().mockRejectedValue(error);
    installFetch((url) => archive(url) ?? { status: 403, body: CHALLENGE });
    const fetcher = new HttpFetcher({ ...options, browserRender: true, render });
    expect((await fetcher.fetch(new URL(`${ORIGIN}/story`))).body).toContain("The archived article text");
    expect(render).toHaveBeenCalledOnce();

    installFetch((url) => url.startsWith("https://web.archive.org/") ? { status: 404 } : { status: 403, body: CHALLENGE });
    await expect(fetcher.fetch(new URL(`${ORIGIN}/story`))).rejects.toBe(error);
    await expect(new HttpFetcher({ ...options, archiveFallback: false, browserRender: true, render }).fetch(new URL(`${ORIGIN}/story`))).rejects.toBe(error);
  });

  it("never renders or archives a rejected private address", async () => {
    const render = vi.fn().mockRejectedValue(new Error("Browser failed"));
    const requests = installFetch(() => ({ status: 403, body: CHALLENGE }));
    await expect(new HttpFetcher({ ...options, browserRender: true, render }).fetch(new URL("http://10.0.0.8/story"))).rejects.toThrow(/non-public address/);
    expect(render).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("reads a page the origin removed or cannot serve, and returns the origin's answer when nothing was captured", async () => {
    installFetch((url) => archive(url) ?? { status: 404, body: "gone" });
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).archive?.capturedAt).toBe("2024-03-02T10:15:00.000Z");

    installFetch((url) => archive(url) ?? { status: 522, body: "origin timed out" });
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).archive?.capturedAt).toBe("2024-03-02T10:15:00.000Z");

    installFetch((url) => url.startsWith("https://web.archive.org/") ? { status: 404, body: "not archived" } : { status: 410, body: "gone" });
    const result = await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`));
    expect(result.status).toBe(410);
    expect(result.archive).toBeUndefined();
  });

  it("reads a page whose site no longer answers, and rethrows when nothing was captured", async () => {
    const dead = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
    installFetch((url) => archive(url) ?? { error: dead });
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).body).toContain("The archived article text");

    installFetch((url) => url.startsWith("https://web.archive.org/") ? { status: 404 } : { error: dead });
    await expect(new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).rejects.toBe(dead);
  });

  it("never sends a refused private address to the archive", async () => {
    const requests = installFetch(() => ({ body: ARTICLE }));
    await expect(new HttpFetcher(options).fetch(new URL("http://10.0.0.8/story"))).rejects.toThrow(/non-public address/);
    expect(requests).toHaveLength(0);
  });

  it("rejects a capture that is only a redirect to the home page, or a challenge", async () => {
    installFetch((url) => {
      if (url.startsWith("https://web.archive.org/web/20261130090000id_/")) return { status: 302, headers: { location: `https://web.archive.org/web/20240302101500id_/${ORIGIN}/` } };
      if (url.startsWith("https://web.archive.org/")) return { body: "<html><body><p>Home page</p></body></html>" };
      return { status: 404, body: "gone" };
    });
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).status).toBe(404);

    installFetch((url) => archive(url, { body: CHALLENGE }) ?? { status: 404, body: "gone" });
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`))).status).toBe(404);
  });

  it("is off unless enabled, and never applies to login requests", async () => {
    const requests = installFetch((url) => archive(url) ?? { status: 403, body: CHALLENGE });
    expect((await new HttpFetcher({ ...options, archiveFallback: false }).fetch(new URL(`${ORIGIN}/story`))).status).toBe(403);
    expect((await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`), {}, { method: "POST", body: "user=a" })).status).toBe(403);
    expect(requests.some(({ url }) => url.startsWith("https://web.archive.org/"))).toBe(false);
  });

  it("extracts the archived copy with the site's own rules and reports where it came from", async () => {
    installFetch((url) => archive(url, { body: `<html><body><nav>Menu</nav><div class="story"><p>${"Archived paragraph. ".repeat(20)}</p></div></body></html>` }) ?? { status: 403, body: CHALLENGE });
    const extractor = new Extractor({ siteConfigs: { "93.184.216.34.txt": "body: //div[@class='story']" }, archiveFallback: true });
    // The extractor builds its own fetcher, so pin the snapshot lookup through the stubbed time.
    vi.useFakeTimers({ now: NOW(), toFake: ["Date"] });
    try {
      const content = await extractor.fetchContent(`${ORIGIN}/story`);
      expect(content.html).toContain("Archived paragraph.");
      expect(content.html).not.toContain("Menu");
      expect(content.url).toBe(`${ORIGIN}/story`);
      expect(content.archive?.url).toBe(snapshot(`${ORIGIN}/story`));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("HttpFetcher compression", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetArchiveGate(); });

  it("asks once for an uncompressed copy when a compressed body cannot be decoded", async () => {
    const requests = installFetch((_url, init) => (init.headers as Record<string, string>)["accept-encoding"] === "identity" ? { body: ARTICLE } : { brokenGzip: true });
    const result = await new HttpFetcher({ ...options, archiveFallback: false }).fetch(new URL(`${ORIGIN}/story`));
    expect(result.body).toContain("The archived article text");
    expect(requests.map(({ headers }) => headers["accept-encoding"])).toEqual([undefined, "identity"]);

    installFetch(() => ({ brokenGzip: true }));
    await expect(new HttpFetcher({ ...options, archiveFallback: false }).fetch(new URL(`${ORIGIN}/story`))).rejects.toThrow("terminated");
  });
});

describe("HttpFetcher archive fallback with site rules", () => {
  afterEach(() => { vi.unstubAllGlobals(); resetArchiveGate(); });

  it("still asks the archive when the site config names its own user-agent, and keeps the refusal when nothing was captured", async () => {
    const requests = installFetch((url) => archive(url) ?? { status: 403, body: CHALLENGE });
    const result = await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`), { "user-agent": "site-specific/1.0" });
    expect(result.archive?.url).toBe(snapshot(`${ORIGIN}/story`));
    expect(requests.find(({ url }) => url.startsWith("https://web.archive.org/"))?.headers["user-agent"]).toBe("test-agent/1.0");

    installFetch((url) => url.startsWith("https://web.archive.org/") ? { status: 404 } : { status: 403, body: CHALLENGE });
    const refused = await new HttpFetcher(options).fetch(new URL(`${ORIGIN}/story`));
    expect(refused.status).toBe(403);
    expect(refused.body).toBe(CHALLENGE);
  });
});

describe("HttpFetcher archive pacing", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetArchiveGate(); });

  it("stops asking the archive after it answers 429, until its Retry-After has passed", async () => {
    let archiveCalls = 0;
    installFetch((url) => {
      if (!url.startsWith("https://web.archive.org/")) return { status: 404, body: "gone" };
      archiveCalls += 1;
      return { status: 429, headers: { "content-type": "text/html", "retry-after": "120" }, body: "slow down" };
    });
    const fetcher = new HttpFetcher(options);
    expect((await fetcher.fetch(new URL(`${ORIGIN}/story`))).status).toBe(404);
    expect((await fetcher.fetch(new URL(`${ORIGIN}/other`))).status).toBe(404);
    expect(archiveCalls).toBe(1);

    vi.useFakeTimers({ now: Date.now() + 121_000, toFake: ["Date"] });
    await fetcher.fetch(new URL(`${ORIGIN}/later`));
    expect(archiveCalls).toBe(2);
  });

  it("spaces lookups from the whole process apart", async () => {
    const started: number[] = [];
    installFetch((url) => {
      if (url.startsWith("https://web.archive.org/")) { started.push(Date.now()); return { status: 404 }; }
      return { status: 404, body: "gone" };
    });
    const fetcher = new HttpFetcher({ ...options, archiveSpacingMs: 120 });
    await Promise.all([fetcher.fetch(new URL(`${ORIGIN}/a`)), new HttpFetcher({ ...options, archiveSpacingMs: 120 }).fetch(new URL(`${ORIGIN}/b`)), fetcher.fetch(new URL(`${ORIGIN}/c`))]);
    expect(started).toHaveLength(3);
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(110);
    expect(started[2] - started[1]).toBeGreaterThanOrEqual(110);
  });
});

describe("archived copies of sites that no longer answer", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); resetArchiveGate(); });

  const page = `<html><body><article><p>${"Archived paragraph. ".repeat(20)}</p><img src="${ORIGIN}/photo.jpg" srcset="${ORIGIN}/photo-2x.jpg 2x, https://cdn.example/photo-3x.jpg 3x"><img src="https://cdn.example/elsewhere.png"></article></body></html>`;

  async function extract(origin: Stub) {
    installFetch((url) => archive(url, { body: page }) ?? origin);
    vi.useFakeTimers({ now: NOW(), toFake: ["Date"] });
    return new Extractor({ siteConfigs: { "93.184.216.34.txt": "body: //article" }, archiveFallback: true }).fetchContent(`${ORIGIN}/story`);
  }

  it("show the site's own images from the same capture, and leave other hosts' images alone", async () => {
    const dead = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
    const content = await extract({ error: dead });
    expect(content.archive?.reason).toBe("unreachable");
    expect(content.html).toContain(`src="https://web.archive.org/web/20240302101500im_/${ORIGIN}/photo.jpg"`);
    expect(content.html).toContain(`https://web.archive.org/web/20240302101500im_/${ORIGIN}/photo-2x.jpg 2x, https://cdn.example/photo-3x.jpg 3x`);
    expect(content.html).toContain('src="https://cdn.example/elsewhere.png"');
  });

  it("keep the site's image addresses when the site only refused Wallaby, since readers' browsers can still load them", async () => {
    const content = await extract({ status: 403, body: CHALLENGE });
    expect(content.archive?.reason).toBe("refused");
    expect(content.html).toContain(`src="${ORIGIN}/photo.jpg"`);
  });
});
