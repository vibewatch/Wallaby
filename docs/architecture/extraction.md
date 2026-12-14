# Extraction

`packages/extractor` (`@wallaby/extractor`) is Wallaby's own TypeScript engine
for turning a web page or PDF into a clean, readable article. The server calls
it from `lib/entries.ts` ([Server](server.md#saving-an-article)); it also works
on its own.

## Using it

```ts
import { Extractor } from "@wallaby/extractor";

const extractor = new Extractor({
  siteConfigs: {
    "example.com.txt": `
      title: //h1
      body: //article
      strip: //aside
    `,
  },
});

const article = await extractor.fetchContent("https://example.com/story");
```

Entry points:

- `Extractor.fetchContent(url)`
- `Extractor.cleanupHtml(html, url)`
- `Extractor.setContentAsPrefetched(html)`
- `Extractor.toggleImgNoReferrer(value)`
- `Extractor.reloadConfigFiles(sources)`
- `ContentExtractor`, `ConfigBuilder`, and `SiteConfig`

## How it works

1. **Fetch** the page. Only public addresses can be reached, and each is
   checked again on the connection ([security boundaries](#security-boundaries)).
2. **Site rules.** If one of the site configs matches, apply its XPath rules
   for the title, body, author, date, and content to strip, and follow
   multipage links.
3. **Fallback.** Otherwise, fall back to Readability.
4. **Sanitize** the result and extract metadata: language, images, and
   publication date.
5. **PDFs.** Rebuild headings and paragraphs from the text, drop running
   headers and page numbers, read two-column papers column by column, and keep
   each block's page ([PDF structure](#pdf-structure)).
6. **Unreachable pages.** When a site refuses the server, has removed the page,
   or no longer answers, read the Internet Archive's latest capture and say so
   in the reader. Set `WALLABY_ARCHIVE_FALLBACK=false` to never contact the
   archive.
7. **YouTube videos** ([below](#youtube-videos)) are saved as their transcript.

## Site rules

The engine ships the CC0 site configs from
[graby-site-config](https://github.com/j0k3r/graby-site-config): 2,037 of its
2,059 (configs for sites that no longer exist are deleted), in
`packages/extractor-site-config`. Every directive those configs use is either
implemented or documented below as not applicable.

| Command | What it does |
| --- | --- |
| `npm run test:site-configs` | Reconciles the corpus with the engine |
| `npm run site-configs:refresh` | Mirrors a newer upstream commit and reports what changed |
| `npm run site-configs:retire` | Finds configs whose sites are gone and deletes them |
| `npm run site-configs:live` | Checks each config's upstream test phrases against the live pages |

## Provenance

The engine's public behavior was validated against the extraction contracts
exercised by wallabag's `ContentProxy`. The references consulted were
`j0k3r/graby` at `3f89075` (MIT) and wallabag's integration at `f9d890d53`.
It is an independent implementation, not a port of that code.

## Contract matrix

| Extraction behavior | Status | Engine implementation | Gap to full compatibility |
|---|---|---|---|
| Human-entered URL normalization and `feed:` handling | Supported | `normalizeUrl`; protocol-less URLs default to `https://` (deliberate divergence from upstream `http://` for a modern self-hosted deployment) | Add IDN fixture matrix and PHP edge-case comparison |
| SSRF-aware URL fetching | Supported | DNS resolution blocks private/reserved ranges before each redirect, and the connection pool's own lookup re-applies the rule to the addresses each socket uses, closing the DNS-rebinding window; userinfo blocked | Outbound proxy support; the opt-in headless-browser fallback still resolves names inside Chromium |
| Redirect, timeout, response-size limits | Supported | Manual bounded redirects, abort timeout, streamed byte cap; one retry after a timeout or a connection-level failure (reset, hang-up, connect timeout, temporary DNS error), never for a login POST or a refused address; response headers up to 64 KiB, as browsers allow; a compressed body the server encoded wrongly (gzip followed by trailing text, which browsers ignore) is requested once more uncompressed | HTTP cache |
| Bot-challenge fallback (search-bot profiles) | Supported (opt-in) | `botProfiles` rotates Googlebot/Bingbot then desktop/mobile browser profiles when a GET is met with a challenge status or a 200 interstitial (Cloudflare/Vercel/DataDome/PerimeterX/Akamai); `looksLikeBotChallenge` guards against flagging real articles | Per-host winning-profile memory; `Retry-After`/429 backoff |
| Real-browser rendering | Partial (opt-in) | `browserRender` renders still-challenged GETs in headless Chromium via the optional `playwright` peer dependency (lazy-loaded); every navigation and subresource is SSRF-revalidated and heavy resources are blocked | Automatic rendering of ordinary JavaScript-only shells; per-host render caching |
| Internet Archive fallback | Supported (on by default) | `archiveFallback` reads a page from its latest Wayback Machine capture (the `id_` form, which returns the captured HTML unchanged) when the site refuses it, has removed it (404/410), fails to serve it (500, 502, 504, Cloudflare 520–530), or no longer answers (dead domain, refused or timed-out connection, broken certificate). The page keeps its own URL, so its site config still applies; only the address is sent, never the site's headers or cookies, and never for a login, a POST, or an address the public-address guard refused. A capture that is a redirect to the home page or a challenge page is rejected. When the site did not answer at all, its own images cannot load either, so those on the page's own site are pointed at the same capture (`im_`); images on other hosts, and every image of a site that only refused the server, keep their addresses, since readers' browsers can usually still load them. The archive is a shared public service, so lookups from one server process start at most once a second, and after it answers 429 none are made until its `Retry-After` (or a minute) has passed; a large import therefore cannot flood it. `Content.archive` records the snapshot, which the reader shows with its capture date; `WALLABY_ARCHIVE_FALLBACK=false` turns it off | Reader-proxy services; choosing a capture closer to the save date |
| Custom headers and user agent | Supported | Site-config headers merged into request; upstream default UA/referer, per-host `user_agents`, and `rewrite_url` map; extraction-local cookie jar honors domain, path, expiry, and Secure attributes | Persistent cookie sessions and per-site referer policy |
| Character decoding | Supported | HTTP charset precedence, BOM detection, XML declaration and HTML meta sniffing (`http-equiv` first), `none`/`iso-8850-1` fixups, Windows-1252/UTF family decoding | Port the malformed-encoding and replacement-character fixtures |
| Meta-refresh / Refresh header following | Supported | Follows `Refresh` header and `<meta http-equiv=refresh>` (both attribute orders), bounded by `maxRedirects` | Port `_escaped_fragment_` AJAX-crawl fixtures |
| Tracker stripping | Supported | Removes `utm_*`/`mtm_*` query params and `xtor=RSS` fragment from the effective URL | — |
| Allowed/blocked URL policy | Supported | `allowedUrls` allowlist and `blockedUrls` denylist checked before fetch | — |
| Exact host config | Supported | `ConfigBuilder` | Load config directories/packages from disk |
| One-level wildcard config | Supported | `.example.com` lookup | Mirror every invalid-host/cache nuance |
| Global config merge | Supported | Arrays, scalar fallback, headers, replacements | Full `if_page_contains` merge behavior for next-page rules |
| Site-config parser | Supported | Every directive graby reads, with the same parsing, plus the Full-Text RSS directives `dissolve`, `move_into(target)`, `convert_double_br_tags`, and `skip_id_or_class` that graby ignores; see [Directive coverage](#directive-coverage) | — |
| Site-config corpus | Supported | The CC0 configs from `j0k3r/graby-site-config` at `7bdaa90`, byte for byte, loaded once per server process: 2,037 of its 2,059, because configs for sites that no longer exist are deleted. `npm run site-configs:retire` checks every config's hosts three times, ten minutes apart, and with `--write` deletes a config only when its domain no longer exists, nothing answers and the Internet Archive has no working capture of it from the last year, or a parking or for-sale page answers instead of a site. `npm run site-configs:refresh` mirrors any upstream commit as it is and reports added, updated, and removed files; run `site-configs:retire` again after it | — |
| Fingerprint-based configs | Supported | Default Blogger (both orders), WordPress, Medium (`data-rh`), Substack, and ippen.media fingerprints plus configurable regex-to-host map | Port the complete upstream fingerprint fixture matrix |
| OpenGraph metadata | Supported | Title, non-`data:` image (og:image → url → secure_url), locale, published-over-modified date | Fixture parity for duplicate/invalid properties |
| JSON-LD metadata | Supported | Graph flattening, headline/name, authors, dates, images, article body; ignores `Organization\|WebSite\|Person\|VideoGame` and their names as title candidates | Match upstream graby's title conflict behavior on every fixture |
| Site XPath title/body/author/date | Supported | JSDOM XPath evaluation through a vendored copy of jsdom's engine (`src/vendor/jsdom-xpath.ts`) whose document-order sort, child axis, and union are linear instead of quadratic in sibling count, so a book-length page extracts in seconds rather than tens of minutes; a test checks it selects what jsdom's own engine does. Explicit string/node handling, including scalar JSON-LD body rules; zero-argument `name()` and `local-name()`, which jsdom cannot evaluate, are rewritten to the equivalent `local-name(.)`; non-node selectors are skipped safely and matched entity nodes removed from the DOM | Port upstream graby's full malformed-XPath and DOM mutation fixtures |
| hNews / Instapaper / Schema.org autodetection | Supported | `hentry` entry-title/entry-content/published/vcard-author, `instapaper_title`/`instapaper_body`, `itemprop=articleBody`, `rel=author`, `meta[name=author]`, `time[pubdate]` fallbacks | Port upstream microformat fixtures |
| Language detection | Supported | `html[lang]`/`DC.language` over `og:locale`, then `Content-Language` response header | — |
| Readability fallback | Supported | Mozilla Readability, used only for still-missing title/body. When a site's own rules yield no article at all (nothing isolated, or under 50 characters with no image or media), usually because a redesign left a strip rule removing the article or a body rule matching an empty element, the page is extracted again with the global rules alone, keeping the site's title, date, and authors; `autodetect_on_failure: no` opts a site out | Compare scoring and pruning against `j0k3r/php-readability`; tune divergent fixtures |
| String replacement, strip, class/id strip, attribute strip, wrap | Supported | Pre- and post-extraction DOM transforms; post-strip attributes are removed after publisher selectors run; quote-stripped class/id/image-src matching | Conditional transform ordering parity corpus |
| Lazy image promotion | Supported | Upstream default attribute set incl. `data-srcset`→`srcset`, plus WordPress `noscript` sibling restoration | Port complete source/srcset edge-case fixtures |
| Content cleanup | Supported | Whole-body cleanup retains supplementary article sections; empty `<a>`/`<p>` removal, single-child container unwrap, leading duplicate-title heading removal, self-closing iframe placeholder | Port `normalize()`/nested-unwrap fixtures |
| Prefetched/imported content | Supported | Saved HTML survives initial API saves, duplicate saves, and content updates without requiring publisher wrappers; prefetched input never triggers login, single-page, or next-page requests | — |
| Relative URL rewriting | Supported | `href`, `src`, `poster`, and `srcset`; in-page `#anchor` links preserved | CSS URL rewriting and `<base>` corner cases |
| XSS cleanup | Supported | Allowlist sanitizer removes scripts, event handlers, styles, unsafe schemes; disable with `xssFilter: false` | Differential security corpus against htmLawed; policy review for embeds |
| No-referrer images | Supported | `referrerpolicy=no-referrer` | None known |
| Link preserve/footnotes/remove | Supported | Configurable cleanup modes with deduplicated footnotes (disabled for Wikipedia as upstream graby does) | Port upstream footnote DOM fixtures |
| Native-ad clue | Supported | XPath match | Behavioral fixture |
| Next-page and multipage extraction | Supported | Conditional XPath discovery, normalized fetch, loop/MIME/ceiling detection; transport failures and interrupted walks retain the first page, discard partial additional pages, and append the upstream "continues on subsequent pages" notice | Port remaining page-break failure fixtures |
| Single-page link | Supported | Conditional XPath fetch and re-extraction before multipage handling | Port upstream redirect/failure fixtures |
| Authenticated sites | Supported | Per-user AES-256-GCM credentials, config-driven form POST, shared cookies through dynamic token requests and redirects, `not_logged_in_xpath` retry, and sandboxed `request_html`, `xpath`, `preg_match`, and `config.getLoginUri` fields | Live smoke tests remain deployment/provider-specific and require real credentials |
| HTML and XHTML MIME | Supported | Metadata and readable extraction | Feed/oEmbed discovery behavior |
| Images | Supported | Safe linked image document | Dimensions/type metadata |
| Plain text | Supported | Escaped `<pre>` output | Charset fixtures |
| PDF | Supported | Bounded byte-preserving fetch; title/author/creation-date metadata; headings and paragraphs rebuilt from PDF.js text positions (see [PDF structure](#pdf-structure)); escaped output with `data-page` on every block; safe-link fallback for invalid, encrypted, too long, or image-only (scanned) files | — |
| Other MIME actions | Supported | Full-MIME-first and top-level-type fallback matrix, configurable link labels, safe generic download fallback, and explicit exclusion errors | — |
| Summary/excerpt | Supported | Clean, bounded excerpt | Entity-aware truncation parity |
| Logging | Supported | Injectable debug/info/warn/error interface; host/status/MIME/auth lifecycle events; no-op default; tests prove credentials and cookies are never emitted | — |

## Directive coverage

graby-site-config uses 45 directive names. Wallaby implements every directive graby reads, parsed the same way, and four Full-Text RSS directives graby ignores:

| Directive | Configs | What it does |
|---|---|---|
| `convert_double_br_tags: yes` | 27 | Turns text laid out with `<br><br>` into paragraphs before parsing |
| `dissolve: //xpath` | 10 | Replaces matched elements with their children, keeping the content |
| `move_into(target): //xpath` | 4 | Moves matched elements to the end of the target (`body` means the document body), so content outside the body rule is kept |
| `skip_id_or_class: name` | 2 | Leaves elements with that id or class, their contents, and their ancestors in place when the body is pruned |

Two graby behaviors behind the core directives were also matched. A body selected by a site's `body` rule is pruned unless the config says `prune: no` (902 configs set `prune`, 889 of them to `no`): php-readability's prepArticle steps are reproduced in order with Mozilla Readability's cleaners, removing scripts, forms, navigation, buttons, and link-heavy or contentless blocks while keeping asides and footers. Saved, imported, and captured HTML is never pruned. When a body rule matches several elements, a match nested inside one already taken is skipped instead of repeating its text.

These directives are used by configs but change nothing in Wallaby, as in graby:

| Directive | Configs | Why it does not apply |
|---|---|---|
| `tidy` | 456 | HTML Tidy repair before parsing; jsdom's HTML5 parser already performs spec-defined error recovery |
| `parser` | 8 | Chooses graby's PHP HTML parser |
| `test_url`, `test_contains` | 2,844 / 209 | Test metadata; `npm run site-configs:live` checks them against the live pages |
| `insert_detected_image: no` | 32 | Wallaby never inserts the detected image into the article |
| `strip_comments: no` | 7 | Saved HTML is sanitized, so comments never reach the reader |
| `footnotes` | 9 | A presentation preference; link handling is an instance-wide option |
| `autodetect_next_page` | 8 | Heuristic paging; next pages follow `next_page_link` rules |
| `single_page_link_in_feed` | 1 | Applies only to Full-Text RSS feeds |

Four further names are upstream misspellings (`titl`, `test_rul`, `test_content`, `test`), and three `https` lines are stray URLs rather than directives.

## Live coverage

`npm run site-configs:live -- --all` extracts every config's first `test_url` (and checks `test_contains` phrases where a config has them), counting pages read from the Internet Archive separately; set `WALLABY_ARCHIVE_FALLBACK=false` to measure the live sites alone. Runs on 2026-11-30 from a datacenter network, before and after the fixes below:

| Outcome | Before | After |
|---|---|---|
| Article extracted | 1,283 of 2,085 (61.5%) | 1,644 of 2,085 (78.8%) |
| … from the site itself | 1,283 | 1,280 |
| … from the Internet Archive, because the site refused, removed, or could not serve the page | — | 364 |
| Fetched but no article (consent walls, JavaScript-only pages, challenges served as HTTP 200) | 101 | 125 |
| Refused by the site (bot protection against datacenter addresses), with no usable capture | 366 | 140 |
| Gone (404/410) or failing (5xx), with no usable capture | 184 | 88 |
| Network failure, or no answer within the run's 90-second budget | 151 | 88 |

The fixes behind the difference, each measured on the pages it applies to:

- **Internet Archive fallback**, on by default: of the 378 refused pages it read 238 from a capture (63%); of the 168 removed pages, 85; of the 140 unreachable ones, 49. Spot checks of the archived extractions found the real articles, captured between 2014 and 2026. A headless browser after search-bot profiles (`WALLABY_BROWSER_RENDER`) read 89 of the same 378 refused pages (24%), and a commercial reader proxy, as ReadWise uses, about half of the 137 left after the archive, but some of those were the sites' block pages returned as content; neither is enabled by default, and the proxy is not implemented because every saved address would be sent to a third party.
- **Stale site rules**: 7 of the 101 fetched-but-empty pages, whose upstream rules no longer match a redesigned site, are now extracted by generic detection.
- **Transport**: response headers up to 64 KiB (larevuedesmedias.ina.fr sends 24 KiB) and an uncompressed retry when gzip is followed by trailing text (framablog.org).
- **XPath engine**: jsdom's engine is quadratic in sibling count. A 6.7 MB Project Gutenberg book took over fifteen minutes to extract, blocking the server, and now takes 19 seconds; the vendored engine selected exactly what jsdom's does for all 5,501 distinct corpus expressions on 30 live pages (165,030 evaluations).

These runs predate deleting the 22 configs whose sites no longer exist; their 22 test pages are among the 2,085, and 7 of them were read from archived copies, which generic detection extracts as fully without those rules.

What remains is mostly outside the extractor: sites refusing datacenter addresses whose pages were never archived, test pages that no longer exist anywhere, and pages that render their article with JavaScript only. Sites that refuse the server can still be saved from the browser companion with **Save content from this page**, which sends the article text from the reader's own copy. Some upstream configs point at sites whose markup has changed; those are fixed upstream, in [graby-site-config](https://github.com/j0k3r/graby-site-config), and mirrored with `npm run site-configs:refresh`.

## Security boundaries

The fetcher does not trust a URL merely because parsing succeeds. It accepts only HTTP(S), rejects URL credentials and local hostnames, resolves every redirect target, and rejects non-public IP ranges. The same range check runs again inside the connection's DNS lookup, so a name that resolves differently on the second query cannot reach a private address. Responses are streamed into a fixed byte budget. Extracted HTML passes through a narrow allowlist before it is persisted or rendered.

Cookie state is scoped to one extraction and follows domain, path, expiry, and Secure rules. Cross-origin redirects remove explicit Cookie and Authorization headers, and 307/308 redirects cannot replay a login POST body to another origin.

Site credentials are stored only as versioned AES-256-GCM payloads with a fresh nonce per value. The deployment key is validated as a base64-encoded 32-byte value and never stored in Prisma. Rotating it requires re-entering saved credentials; corrupted or incorrectly keyed ciphertext fails authentication rather than returning partial plaintext.

## Tests

The test suite covers:

- repeated, boolean, header, replacement, conditional, and wrapper site-config directives;
- exact host, wildcard host, and global fallback precedence;
- XPath-selected content and title;
- OpenGraph and JSON-LD metadata;
- Readability fallback;
- lazy image promotion, URL absolutization, no-referrer images, and script removal;
- injected transport and prefetched-content paths.
- fingerprint config selection plus bounded single-page and multipage retrieval.
- static and dynamic authenticated form fields, XPath/regex token discovery, login cookies, and protected article retrieval through an injected transport.
- the default ZIP/audio/video actions, full-MIME precedence, custom labels, escaped link output, and configured MIME exclusions.
- reconciliation of all 2,037 shipped configs: 910 title rules, 1,992 body rules, 8,843 strip rules, and 48 authenticated-site definitions; every one of their 8,476 XPath expressions evaluates except three that are invalid XPath 1.0 upstream (recorded with reasons in `packages/extractor-site-config/known-issues.json`).
- every directive any config uses is implemented or documented as not applicable; a corpus refresh that introduces an unknown directive fails the test suite.
- the Internet Archive fallback for refused, removed, failing, and unreachable pages, its pacing and 429 pause, and that it never applies to logins, private addresses, or home-page captures;
- the vendored XPath engine selecting what jsdom's own engine selects, and extracting an 8,000-paragraph page in linear time;
- the generic fallback for site rules that yield no article, and its limits (image-only results and `autodetect_on_failure: no`).

Full equivalence with the upstream reference implementations requires porting their fixtures and running a differential corpus that compares semantic fields and sanitized DOM output. Until those contract rows and fixtures are complete, the engine is production-useful but does not claim byte-for-byte output equivalence with any other engine.

## YouTube videos

`packages/extractor/src/youtube.ts` handles watch, shorts, live, embed, and `youtu.be` links:

- **Details and tracks** come from the watch page's `ytInitialPlayerResponse` (title, channel,
  length, largest thumbnail, publish date, and caption tracks). The page is requested with
  YouTube's consent cookies, so a consent page doesn't stand in for it. Nothing else is called,
  and no API key is used.
- **Track.** Captions people wrote in a language the caller prefers
  (`fetchContent(url, …, { languages })`), else people's captions in the language spoken (that of
  the speech-recognition track), else the speech-recognition track, else any written track. The
  instance passes no preference; the browser companion uses the browser's languages.
- **Captions** are fetched as `json3` (the XML `srv1` and `srv3` forms are read too), without
  music and applause cues, and merged into paragraphs: a paragraph ends at the end of a sentence
  once it has 400 characters or the speaker pauses for 1.5 s, at any pause of 4 s, and before 900
  characters (speech recognition rarely punctuates).
- **Markup.** Each paragraph is a `<p>` after `<div class="transcript-time">` holding a link to
  `watch?v=…&t=…s`. The link is outside the paragraph, so listening doesn't read it and paragraph
  indexes (highlights, citations, listening) count only the words. A note says when the transcript
  is speech recognition.
- **No transcript.** A video without tracks says it has no captions and keeps its description.
  YouTube often answers servers with a bot check instead of the page (seen from cloud hosts); then
  oEmbed gives the title, channel, and thumbnail, and the content says to save the video with the
  browser companion. The companion reads the player data and the captions in the reader's tab and
  sends them as the page, with the captions in
  `<script type="application/json" id="wallaby-youtube-captions">`; the extractor reads them
  instead of asking YouTube.
- **Entries** keep `videoId` and `videoSeconds`; reloading never replaces a transcript with a copy
  that has none.

Limits: chapters, speaker names, and on-screen text aren't kept; a live stream has no transcript
until YouTube publishes its captions; captions YouTube serves only to signed-in or
proof-of-origin-checked players come back empty, and the content says so.

## PDF structure

`packages/extractor/src/pdf-layout.ts` turns the positioned text runs of each page into an
`<article class="wallaby-pdf">` of `<h2>`, `<h3>`, and `<p>` blocks, each with the `data-page` it
starts on:

- Runs on one baseline form a line; a gap wider than about one em splits it, which keeps the two
  halves of a two-column row apart.
- Lines in the top or bottom tenth of a page whose text (digits ignored) repeats on at least 40%
  of the pages (and two or more), or that are only a page number, are running headers, footers,
  and page numbers, and are dropped.
- The body size is the size most text is set in. Lines at least 15% larger are headings: the
  largest such size is `h2`, smaller ones `h3`; consecutive lines of one heading are joined.
- A paragraph ends at a line gap more than 1.4 times the usual one, an indented first line, or a
  short line that ends a sentence. At a page or column break it continues unless the text before
  the break ended a sentence. A word hyphenated at a line end is joined when the next line starts
  in lower case.
- A page is read as two columns when at least three lines sit wholly left of the page's centre
  and three (and a fifth of all lines) wholly right of it. Full-width lines (titles, abstracts,
  wide figures) are read in place; between them, the left column is read before the right.

Limits: only two columns split near the middle are recognized, so three columns, unequal columns,
and margin notes are read row by row; tables and figure labels become short paragraphs; headings
set in bold at body size, and lists, are read as paragraphs; right-to-left and vertical text keep
the PDF's drawing order. A PDF with fewer than 16 readable characters per page is treated as a
scan: uploads are refused with "This PDF is a scan; text recognition isn't supported yet", and a
saved link falls back to a download link. Text recognition (OCR) is later work.

The tests in `packages/extractor/tests/pdf.test.ts` generate their PDFs with pdf-lib
(`tests/pdf-fixtures.ts`): one column with sections, indents, a hyphenated word, and a paragraph
running onto page 2; two columns under a full-width title; three pages with a running header
and page-number footer; and image-only pages.
