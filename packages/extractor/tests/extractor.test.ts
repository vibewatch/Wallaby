import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { Extractor, type Fetcher, type FetchRequestOptions } from "../src";

describe("Extractor", () => {
  it("extracts redirected content with the final site's rules rather than the source site's", async () => {
    const extractor = new Extractor({
      fetcher: {
        async fetch() {
          return htmlResponse(new URL("https://destination.example/final"),
            "<html><body><div id='source'>Wrong source text.</div><article><h1>Final title</h1><p>Final article text.</p></article></body></html>");
        },
      },
      siteConfigs: {
        "source.example.txt": "body: //div[@id='source']\ntitle: //div[@id='source']\nautodetect_on_failure: no",
        "destination.example.txt": "body: //article\ntitle: //h1\nautodetect_on_failure: no",
      },
    });
    const content = await extractor.fetchContent("https://source.example/story");
    expect(content.title).toBe("Final title");
    expect(content.html).toContain("Final article text.");
    expect(content.html).not.toContain("Wrong source text.");
  });
  it("returns readable content through an injectable transport", async () => {
    const fetcher: Fetcher = {
      async fetch() {
        return {
          body: `<html><head><meta property="og:title" content="Transport title"></head><body><article><p>${"Readable content. ".repeat(80)}</p></article></body></html>`,
          url: "https://example.com/final",
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          mimeType: "text/html",
        };
      },
    };

    const content = await new Extractor({ fetcher }).fetchContent("example.com/article");

    expect(content.title).toBe("Transport title");
    expect(content.url).toBe("https://example.com/final");
    expect(content.status).toBe(200);
    expect(content.isNotParsed).toBe(false);
    expect(content.summary.length).toBeGreaterThan(20);
  });

  it("supports Extractor's prefetched-content path", async () => {
    const extractor = new Extractor();
    extractor.setContentAsPrefetched(`<html><head><title>Prefetched</title></head><body><article><h1>Prefetched</h1><p>${"Offline article. ".repeat(80)}</p></article></body></html>`);
    const content = await extractor.fetchContent("https://example.com/offline");

    expect(content.title).toContain("Prefetched");
    expect(content.html).toContain("Offline article");
  });

  it("cleans saved HTML without discarding supplementary article content", () => {
    const html = new Extractor().cleanupHtml(
      `<article><p>${"The main article is already extracted. ".repeat(80)}</p><aside><p>A supplementary note worth keeping.</p><a href="/notes">Notes</a></aside><script>unsafe()</script></article>`,
      "https://example.com/saved",
    );

    expect(html).toContain("The main article is already extracted.");
    expect(html).toContain("A supplementary note worth keeping.");
    expect(html).toContain('href="https://example.com/notes"');
    expect(html).not.toContain("<script");
  });

  it("keeps a page's ids and classes from posing as the reader's own", () => {
    const html = new Extractor().cleanupHtml(
      `<article><p id="annotation-x" class="dialog selection-annotation language-js">${"An article with its own anchors. ".repeat(60)}<a href="#notes">Notes</a></p><h2 id="notes">Notes</h2><a name="old">Old anchor</a></article>`,
      "https://example.com/saved",
    );

    expect(html).toContain('id="user-content-annotation-x"');
    expect(html).toContain('class="language-js"');
    expect(html).not.toContain("dialog");
    expect(html).not.toContain("selection-annotation");
    expect(html).toContain('href="#user-content-notes"');
    expect(html).toContain('id="user-content-notes"');
    expect(html).toContain('name="user-content-old"');
  });

  it("cleans prefetched content without logging in or following publisher pagination", async () => {
    const extractor = new Extractor({
      fetcher: { async fetch() { throw new Error("Prefetched content must not make network requests"); } },
      siteConfigs: {
        "private.example.txt": [
          "requires_login: yes",
          "login_uri: /session",
          "login_username_field: username",
          "login_password_field: password",
          "body: //div[@class='publisher-wrapper']",
          "next_page_link: //a[@rel='next']",
          "single_page_link: //a[@rel='alternate']",
        ].join("\n"),
      },
    });
    const content = await extractor.fetchContent(
      "https://private.example/story",
      '<p>Saved content without publisher wrappers.</p><a rel="next" href="/next">Next</a><script>unsafe()</script>',
      { username: "reader", password: "secret" },
    );
    expect(content.html).toContain("Saved content without publisher wrappers");
    expect(content.html).not.toContain("<script");
    expect(content.isNotParsed).toBe(false);
    expect(content.nextPageUrl).toBeNull();
  });

  it("uses a fingerprint site config when the requested host has no exact config", async () => {
    const fetcher: Fetcher = {
      async fetch(url) {
        return htmlResponse(url, `<html><head><meta name="generator" content="WordPress 7"></head><body><nav>${"Noise ".repeat(80)}</nav><main id="wordpress-story"><p>${"Fingerprint story. ".repeat(60)}</p></main></body></html>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      fingerprints: { "<meta[^>]+generator[^>]+WordPress": "fingerprint.wordpress.com" },
      siteConfigs: {
        "fingerprint.wordpress.com.txt": "body: //main[@id='wordpress-story']\nautodetect_on_failure: no",
      },
    });

    const content = await extractor.fetchContent("https://unknown.example/story");
    expect(content.html).toContain("Fingerprint story");
    expect(content.html).not.toContain("Noise");
  });

  it("follows a configured single-page link before returning the article", async () => {
    const fetcher: Fetcher = {
      async fetch(url) {
        if (url.pathname === "/print") return htmlResponse(url, `<html><head><title>Complete version</title></head><body><article><p>${"Complete single-page text. ".repeat(60)}</p></article></body></html>`);
        return htmlResponse(url, `<html><head><title>Teaser</title></head><body><article><p>Short teaser.</p></article><a class="print" href="/print">Print</a></body></html>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      siteConfigs: { "example.com.txt": "body: //article\nsingle_page_link: //a[@class='print']" },
    });

    const content = await extractor.fetchContent("https://example.com/story");
    expect(content.url).toBe("https://example.com/print");
    expect(content.html).toContain("Complete single-page text");
    expect(content.html).not.toContain("Short teaser");
  });

  it("concatenates configured next pages and stops on a loop", async () => {
    const calls: string[] = [];
    const fetcher: Fetcher = {
      async fetch(url) {
        calls.push(url.pathname);
        const page = Number(url.searchParams.get("page") ?? 1);
        const nextLink = page < 3 ? `<a rel="next" href="?page=${page + 1}">Next</a>` : "";
        return htmlResponse(url, `<html><head><title>Series</title></head><body><article><p>${`Page ${page} chapter. `.repeat(50)}</p></article>${nextLink}</body></html>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      maxPages: 6,
      siteConfigs: { "example.com.txt": "body: //article\nnext_page_link: //a[@rel='next']" },
    });

    const content = await extractor.fetchContent("https://example.com/series?page=1");
    expect(content.html).toContain("Page 1 chapter");
    expect(content.html).toContain("Page 2 chapter");
    expect(content.html).toContain("Page 3 chapter");
    expect(content.html.match(/wallaby-page-break/g)).toHaveLength(2);
    expect(calls).toEqual(["/series", "/series", "/series"]);
  });

  it("discards partial multi-page content and appends a notice when the walk is interrupted", async () => {
    const fetcher: Fetcher = {
      async fetch(url) {
        const page = Number(url.searchParams.get("page") ?? 1);
        // Every page links to the next, so the walk hits the maxPages ceiling and is interrupted.
        return htmlResponse(url, `<html><head><title>Endless</title></head><body><article><p>${`Page ${page} chapter. `.repeat(50)}</p></article><a rel="next" href="?page=${page + 1}">Next</a></body></html>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      maxPages: 3,
      siteConfigs: { "example.com.txt": "body: //article\nnext_page_link: //a[@rel='next']" },
    });

    const content = await extractor.fetchContent("https://example.com/series?page=1");
    expect(content.html).toContain("Page 1 chapter");
    expect(content.html).toContain("could not extract");
    expect(content.html).not.toContain("Page 3 chapter");
  });

  it("keeps the first page and reports a transport failure during a multipage walk", async () => {
    const warnings: string[] = [];
    const extractor = new Extractor({
      fetcher: {
        async fetch(url) {
          const page = Number(url.searchParams.get("page") ?? 1);
          if (page === 3) throw new Error("The connection closed");
          return htmlResponse(url, `<article><p>Page ${page} content.</p></article><a rel="next" href="?page=${page + 1}">Next</a>`);
        },
      },
      logger: { debug() {}, info() {}, error() {}, warn(message) { warnings.push(message); } },
      siteConfigs: { "example.com.txt": "body: //article\nnext_page_link: //a[@rel='next']" },
    });
    const content = await extractor.fetchContent("https://example.com/series?page=1");

    expect(content.html).toContain("Page 1 content");
    expect(content.html).not.toContain("Page 2 content");
    expect(content.html).toContain("subsequent pages which we could not extract");
    expect(content.nextPageUrl).toBe("https://example.com/series?page=3");
    expect(content.isNotParsed).toBe(false);
    expect(warnings).toContain("extractor.pagination.interrupted");
  });

  it("logs in with site-config fields and carries cookies to the article request", async () => {
    const requests: { url: string; request?: FetchRequestOptions }[] = [];
    const fetcher: Fetcher = {
      async fetch(url, _headers, request) {
        requests.push({ url: url.toString(), request });
        if (url.pathname === "/session") {
          expect(request?.method).toBe("POST");
          expect(request?.body).toContain("account=reader%40example.com");
          expect(request?.body).toContain("secret=correct-horse");
          expect(request?.body).toContain("remember=yes");
          return { ...htmlResponse(url, "logged in"), setCookies: ["session=abc123"] };
        }
        expect(request?.cookies).toContain("session=abc123");
        return htmlResponse(url, `<html><head><title>Private</title></head><body><article><p>${"Private article. ".repeat(70)}</p></article></body></html>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      siteConfigs: {
        "private.example.txt": [
          "requires_login: yes",
          "login_uri: /session",
          "login_username_field: account",
          "login_password_field: secret",
          "login_extra_fields: remember=yes",
          "body: //article",
        ].join("\n"),
      },
    });

    const content = await extractor.fetchContent(
      "https://private.example/story",
      undefined,
      { username: "reader@example.com", password: "correct-horse" },
    );
    expect(content.html).toContain("Private article");
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual(["/session", "/story"]);
  });

  it("evaluates site-config login expressions for dynamic form fields", async () => {
    const requests: { path: string; request?: FetchRequestOptions }[] = [];
    const fetcher: Fetcher = {
      async fetch(url, _headers, request) {
        requests.push({ path: url.pathname, request });
        if (url.pathname === "/session" && request?.method !== "POST") {
          return { ...htmlResponse(url, '<form><input name="csrf" value="xpath-token"></form>'), setCookies: ["prelogin=csrf-session; Path=/; Secure; HttpOnly"] };
        }
        if (url.pathname === "/nonce") {
          expect(request?.cookies).toContain("prelogin=csrf-session");
          return { ...htmlResponse(url, '<script>window.config={"security":"regex-token"}</script>'), setCookies: ["nonce=ready; Path=/; Secure"] };
        }
        if (url.pathname === "/session") {
          expect(request?.body).toContain("csrf=xpath-token");
          expect(request?.body).toContain("security=regex-token");
          expect(request?.cookies).toEqual(expect.arrayContaining(["prelogin=csrf-session", "nonce=ready"]));
          return { ...htmlResponse(url, "logged in"), setCookies: ["session=dynamic"] };
        }
        expect(request?.cookies).toContain("session=dynamic");
        return htmlResponse(url, `<article><p>${"Authenticated expression content. ".repeat(60)}</p></article>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      siteConfigs: {
        "private.example.txt": [
          "requires_login: yes",
          "login_uri: /session",
          "login_username_field: account",
          "login_password_field: secret",
          "login_extra_fields: csrf=@=xpath('//input[@name=\"csrf\"]/@value', request_html(config.getLoginUri()))",
          "login_extra_fields: security=@=preg_match('/security\\\":\\\"([a-z-]+)\\\"/si', request_html('https://private.example/nonce'))",
          "body: //article",
        ].join("\n"),
      },
    });

    const content = await extractor.fetchContent("https://private.example/story", undefined, { username: "reader", password: "secret" });
    expect(content.html).toContain("Authenticated expression content");
    expect(requests.map(({ path }) => path)).toEqual(["/session", "/nonce", "/session", "/story"]);
  });

  it("extracts PDF text, title, author, and creation date", async () => {
    const pdf = await PDFDocument.create();
    pdf.setTitle("A portable PDF story");
    pdf.setAuthor("Ada Reader");
    pdf.setCreationDate(new Date("2024-03-02T10:20:30Z"));
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage();
    page.drawText("Extracted PDF article text for offline reading.", { x: 50, y: 700, size: 14, font });
    const bytes = await pdf.save();
    const fetcher: Fetcher = {
      async fetch(url) {
        return {
          body: "",
          bytes,
          url: url.toString(),
          status: 200,
          headers: { "content-type": "application/pdf" },
          mimeType: "application/pdf",
        };
      },
    };

    const content = await new Extractor({ fetcher }).fetchContent("https://example.com/story.pdf");
    expect(content.title).toBe("A portable PDF story");
    expect(content.authors).toEqual(["Ada Reader"]);
    expect(content.date).toBe("2024-03-02T10:20:30.000Z");
    expect(content.html).toContain("Extracted PDF article text");
    expect(content.mimeType).toBe("application/pdf");
    expect(content.isNotParsed).toBe(false);
  });

  it.each([
    ["application/zip", "ZIP", "Download ZIP"],
    ["audio/mpeg", "Audio", "Download Audio"],
    ["video/mp4", "Video", "Download Video"],
  ])("uses default MIME actions for %s", async (mimeType, title, linkText) => {
    const content = await new Extractor({ fetcher: mimeResponse(mimeType) }).fetchContent("https://example.com/asset");

    expect(content.title).toBe(title);
    expect(content.html).toBe(`<a href="https://example.com/asset">${linkText}</a>`);
    expect(content.mimeType).toBe(mimeType);
    expect(content.isNotParsed).toBe(false);
  });

  it("prefers a full MIME action over its top-level fallback", async () => {
    const extractor = new Extractor({
      fetcher: mimeResponse("image/svg+xml"),
      contentTypeActions: {
        image: { action: "link", name: "Picture" },
        "image/svg+xml": { action: "link", name: "Vector" },
      },
    });

    const content = await extractor.fetchContent("https://example.com/art.svg");
    expect(content.title).toBe("Vector");
    expect(content.html).toContain('alt="Vector"');
    expect(content.image).toBe("https://example.com/art.svg");
  });

  it("supports custom link names without allowing HTML injection", async () => {
    const extractor = new Extractor({
      fetcher: mimeResponse("application/vnd.example"),
      contentTypeActions: {
        "application/vnd.example": { action: "link", name: '<Custom & "safe">' },
      },
    });

    const content = await extractor.fetchContent("https://example.com/custom.bin");
    expect(content.title).toBe('<Custom & "safe">');
    expect(content.html).toBe('<a href="https://example.com/custom.bin">Download &lt;Custom &amp; &quot;safe&quot;&gt;</a>');
  });

  it("rejects a MIME type configured for exclusion", async () => {
    const extractor = new Extractor({
      fetcher: mimeResponse("application/x-msdownload"),
      contentTypeActions: {
        "application/x-msdownload": { action: "exclude", name: "Executable" },
      },
    });

    await expect(extractor.fetchContent("https://example.com/virus.exe")).rejects.toThrow(
      'The URL "https://example.com/virus.exe" is blocked by its MIME action.',
    );
  });

  it("keeps the specialized plain-text path behind the MIME action matrix", async () => {
    const fetcher = mimeResponse("text/plain", '<unsafe> & "readable"');
    const content = await new Extractor({ fetcher }).fetchContent("https://example.com/note.txt");

    expect(content.title).toBe("Plain text");
    expect(content.html).toBe("<pre>&lt;unsafe&gt; &amp; &quot;readable&quot;</pre>");
  });

  it("emits structured diagnostics without credential values", async () => {
    const events: { level: string; message: string; context?: Record<string, unknown> }[] = [];
    const logger = Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (message: string, context?: Record<string, unknown>) => events.push({ level, message, context })])) as never;
    const fetcher: Fetcher = {
      async fetch(url, _headers, request) {
        if (url.pathname === "/login") return { ...htmlResponse(url, "ok"), setCookies: ["session=redacted"] };
        expect(request?.cookies).toContain("session=redacted");
        return htmlResponse(url, `<article><p>${"Logged article. ".repeat(60)}</p></article>`);
      },
    };
    const extractor = new Extractor({
      fetcher,
      logger,
      siteConfigs: { "private.example.txt": "requires_login: yes\nlogin_uri: /login\nlogin_username_field: user\nlogin_password_field: pass\nbody: //article" },
    });
    await extractor.fetchContent("https://private.example/story", undefined, { username: "sensitive-user", password: "sensitive-password" });
    expect(events.map(({ message }) => message)).toEqual(expect.arrayContaining(["extractor.fetch.start", "extractor.login.start", "extractor.login.complete", "extractor.fetch.complete"]));
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("sensitive-user");
    expect(serialized).not.toContain("sensitive-password");
    expect(serialized).not.toContain("session=redacted");
  });
});

function htmlResponse(url: URL, body: string) {
  return {
    body,
    url: url.toString(),
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    mimeType: "text/html",
  };
}

function mimeResponse(mimeType: string, body = ""): Fetcher {
  return {
    async fetch(url) {
      return {
        body,
        url: url.toString(),
        status: 200,
        headers: { "content-type": mimeType },
        mimeType,
      };
    },
  };
}
