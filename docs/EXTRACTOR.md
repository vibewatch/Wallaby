# Extraction engine map

`packages/extractor` (`@wallaby/extractor`) is Wallaby's own TypeScript article-extraction engine. Its public behavior was validated against the extraction contracts exercised by wallabag's `ContentProxy`; the reference implementations consulted during development were `j0k3r/graby` at `3f89075` (MIT) and wallabag's integration at `f9d890d53`. It is an independent implementation, not a port of that code.

The engine exposes these entry points:

- `Extractor.fetchContent(url)`
- `Extractor.cleanupHtml(html, url)`
- `Extractor.setContentAsPrefetched(html)`
- `Extractor.toggleImgNoReferrer(value)`
- `Extractor.reloadConfigFiles(sources)`
- `ContentExtractor`, `ConfigBuilder`, and `SiteConfig`

## Contract matrix

| Extraction behavior | Status | Engine implementation | Gap to full compatibility |
|---|---|---|---|
| Human-entered URL normalization and `feed:` handling | Supported | `normalizeUrl`; protocol-less URLs default to `https://` (deliberate divergence from upstream `http://` for a modern self-hosted deployment) | Add IDN fixture matrix and PHP edge-case comparison |
| SSRF-aware URL fetching | Supported | DNS resolution blocks private/reserved ranges before each redirect, and the connection pool's own lookup re-applies the rule to the addresses each socket uses, closing the DNS-rebinding window; userinfo blocked | Outbound proxy support; the opt-in headless-browser fallback still resolves names inside Chromium |
| Redirect, timeout, response-size limits | Supported | Manual bounded redirects, abort timeout, streamed byte cap; one retry after a timeout or a connection-level failure (reset, hang-up, connect timeout, temporary DNS error), never for a login POST or a refused address | HTTP cache |
| Bot-challenge fallback (search-bot profiles) | Supported (opt-in) | `botProfiles` rotates Googlebot/Bingbot then desktop/mobile browser profiles when a GET is met with a challenge status or a 200 interstitial (Cloudflare/Vercel/DataDome/PerimeterX/Akamai); `looksLikeBotChallenge` guards against flagging real articles | Per-host winning-profile memory; `Retry-After`/429 backoff |
| Real-browser rendering | Partial (opt-in) | `browserRender` renders still-challenged GETs in headless Chromium via the optional `playwright` peer dependency (lazy-loaded); every navigation and subresource is SSRF-revalidated and heavy resources are blocked | Automatic rendering of ordinary JavaScript-only shells; reader-proxy / archival fallbacks; per-host render caching |
| Custom headers and user agent | Supported | Site-config headers merged into request; upstream default UA/referer, per-host `user_agents`, and `rewrite_url` map; extraction-local cookie jar honors domain, path, expiry, and Secure attributes | Persistent cookie sessions and per-site referer policy |
| Character decoding | Supported | HTTP charset precedence, BOM detection, XML declaration and HTML meta sniffing (`http-equiv` first), `none`/`iso-8850-1` fixups, Windows-1252/UTF family decoding | Port the malformed-encoding and replacement-character fixtures |
| Meta-refresh / Refresh header following | Supported | Follows `Refresh` header and `<meta http-equiv=refresh>` (both attribute orders), bounded by `maxRedirects` | Port `_escaped_fragment_` AJAX-crawl fixtures |
| Tracker stripping | Supported | Removes `utm_*`/`mtm_*` query params and `xtor=RSS` fragment from the effective URL | — |
| Allowed/blocked URL policy | Supported | `allowedUrls` allowlist and `blockedUrls` denylist checked before fetch | — |
| Exact host config | Supported | `ConfigBuilder` | Load config directories/packages from disk |
| One-level wildcard config | Supported | `.example.com` lookup | Mirror every invalid-host/cache nuance |
| Global config merge | Supported | Arrays, scalar fallback, headers, replacements | Full `if_page_contains` merge behavior for next-page rules |
| Site-config parser | Supported | Every directive graby reads, with the same parsing, plus the Full-Text RSS directives `dissolve`, `move_into(target)`, `convert_double_br_tags`, and `skip_id_or_class` that graby ignores; see [Directive coverage](#directive-coverage) | — |
| Site-config corpus | Supported | All 2,059 CC0 configs from `j0k3r/graby-site-config` at `7bdaa90`, byte for byte, loaded once per server process; `npm run site-configs:refresh` mirrors any upstream commit and reports added, updated, and removed files | — |
| Fingerprint-based configs | Supported | Default Blogger (both orders), WordPress, Medium (`data-rh`), Substack, and ippen.media fingerprints plus configurable regex-to-host map | Port the complete upstream fingerprint fixture matrix |
| OpenGraph metadata | Supported | Title, non-`data:` image (og:image → url → secure_url), locale, published-over-modified date | Fixture parity for duplicate/invalid properties |
| JSON-LD metadata | Supported | Graph flattening, headline/name, authors, dates, images, article body; ignores `Organization\|WebSite\|Person\|VideoGame` and their names as title candidates | Match upstream graby's title conflict behavior on every fixture |
| Site XPath title/body/author/date | Supported | JSDOM XPath evaluation with explicit string/node handling, including scalar JSON-LD body rules; zero-argument `name()` and `local-name()`, which jsdom cannot evaluate, are rewritten to the equivalent `local-name(.)`; non-node selectors are skipped safely and matched entity nodes removed from the DOM | Port upstream graby's full malformed-XPath and DOM mutation fixtures |
| hNews / Instapaper / Schema.org autodetection | Supported | `hentry` entry-title/entry-content/published/vcard-author, `instapaper_title`/`instapaper_body`, `itemprop=articleBody`, `rel=author`, `meta[name=author]`, `time[pubdate]` fallbacks | Port upstream microformat fixtures |
| Language detection | Supported | `html[lang]`/`DC.language` over `og:locale`, then `Content-Language` response header | — |
| Readability fallback | Supported | Mozilla Readability, used only for still-missing title/body | Compare scoring and pruning against `j0k3r/php-readability`; tune divergent fixtures |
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
| PDF | Supported | Bounded byte-preserving fetch, text/title/author/creation-date extraction through PDF.js, escaped readable output, and safe-link fallback for invalid, encrypted, or image-only files | — |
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

`npm run site-configs:live -- --all` extracts every config's first `test_url` (and checks `test_contains` phrases where a config has them). The run on 2026-11-30, from the production VM's datacenter network:

| Outcome | Sites |
|---|---|
| Article extracted | 1,283 of 2,085 (61.5%) |
| Fetched but no article (consent walls, JavaScript-only pages, bot challenges served as HTTP 200) | 101 |
| Refused by the site (HTTP 401/402/403/429: bot protection against datacenter IP addresses) | 366 |
| Test page gone (HTTP 404/410, domain no longer resolves) | 184 |
| Network failure or server error, after one retry | 151 |

Of the pages that could be fetched, 92.7% yield an article; of the sites still online, 67.5% work from a datacenter address. None of the 101 fetched-but-empty pages carry more readable text than Wallaby extracts (Mozilla Readability finds as little or less). Sites that refuse the server can still be saved from the browser companion with **Save content from this page**, which sends the article text from the reader's own copy. A user agent claiming to be a browser rescued 2 of 333 refused pages in a separate trial, and the opt-in `WALLABY_BOT_PROFILES` search-bot profiles 26.

## Security boundaries

The fetcher does not trust a URL merely because parsing succeeds. It accepts only HTTP(S), rejects URL credentials and local hostnames, resolves every redirect target, and rejects non-public IP ranges. The same range check runs again inside the connection's DNS lookup, so a name that resolves differently on the second query cannot reach a private address. Responses are streamed into a fixed byte budget. Extracted HTML passes through a narrow allowlist before it is persisted or rendered.

Cookie state is scoped to one extraction and follows domain, path, expiry, and Secure rules. Cross-origin redirects remove explicit Cookie and Authorization headers, and 307/308 redirects cannot replay a login POST body to another origin.

Site credentials are stored only as versioned AES-256-GCM payloads with a fresh nonce per value. The deployment key is validated as a base64-encoded 32-byte value and never stored in Prisma. Rotating it requires re-entering saved credentials; corrupted or incorrectly keyed ciphertext fails authentication rather than returning partial plaintext.

## Verification currently present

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
- reconciliation of all 2,059 configs: 914 title rules, 2,012 body rules, 8,880 strip rules, and 48 authenticated-site definitions; every one of their 8,527 XPath expressions evaluates except three that are invalid XPath 1.0 upstream (recorded with reasons in `packages/extractor-site-config/known-issues.json`).
- every directive any config uses is implemented or documented as not applicable; a corpus refresh that introduces an unknown directive fails the test suite.

Full equivalence with the upstream reference implementations requires porting their fixtures and running a differential corpus that compares semantic fields and sanitized DOM output. Until those contract rows and fixtures are complete, the engine is production-useful but does not claim byte-for-byte output equivalence with any other engine.
