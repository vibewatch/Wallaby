# Wallaby API

A small JSON API for your own scripts and the browser companion. It uses the same filters, search, and rules as the app, so a query here selects exactly what the library shows.

## Authentication

Create a personal token under **Settings → API access** and send it as a bearer token:

```bash
curl -H "Authorization: Bearer wby_…" https://wallaby.example/api/entries
```

Tokens are shown once and stored only as hashes. Revoke them in Settings; an emailed or administrator password reset revokes all of them. Requests from the signed-in app also work with its session, but a write that the browser marks as coming from another site is refused.

## Conventions

- Bodies are JSON only (`Content-Type: application/json`); anything else returns `415`. Unknown fields are rejected, not ignored. The exceptions are file uploads: a PDF to `POST /api/entries` and an OPML file to `POST /api/feeds/opml`.
- Fields are camelCase; times are ISO 8601 strings; IDs are opaque strings.
- Every error has one shape, with a stable `code`:

```json
{ "error": { "code": "invalid_request", "message": "The request body or parameters are invalid", "details": [{ "path": "title", "message": "…" }] } }
```

| Status | Codes |
|---|---|
| 400 | `invalid_request`, `invalid_json`, `invalid_url` |
| 401 | `access_denied` |
| 404 | `not_found` |
| 413 | `pdf_too_large`, `opml_too_large` |
| 415 | `unsupported_media_type` |
| 422 | `page_unavailable`, `pdf_scanned`, `pdf_invalid`, `feed_not_found`, `feed_unavailable`, `invalid_opml` |

## Entries

An entry:

```json
{
  "id": "cmx…",
  "url": "https://example.com/story",
  "originUrl": null,
  "title": "A story",
  "summary": "…",
  "domain": "example.com",
  "language": "en",
  "readingTime": 6,
  "previewImage": "https://example.com/cover.jpg",
  "authors": ["Ada Writer"],
  "publishedAt": "2026-01-02T08:00:00.000Z",
  "archived": false,
  "archivedAt": null,
  "starred": true,
  "starredAt": "2026-01-03T09:00:00.000Z",
  "tags": ["essays"],
  "readingProgress": 0.4,
  "extractionFailed": false,
  "snapshot": null,
  "shareUrl": null,
  "originalFile": null,
  "createdAt": "2026-01-03T09:00:00.000Z",
  "updatedAt": "2026-01-03T09:00:00.000Z"
}
```

Add `include=content` to any entry request to receive the sanitized article HTML as `content`.

`originalFile` is set for an uploaded PDF: `{ "url": "/api/entries/cmx…/original", "name": "report.pdf" }`.

`snapshot` is set when the site refused Wallaby, had removed the page, or no longer answered, and the article was read from the Internet Archive instead: `{ "url": "https://web.archive.org/web/20240302101500id_/https://example.com/story", "capturedAt": "2024-03-02T10:15:00.000Z" }`. Refetching the entry clears it once the site serves the page again.

### `GET /api/entries`

Returns `{ "items": [entry], "page", "perPage", "total" }`.

| Parameter | Meaning |
|---|---|
| `view` | `all` (default), `unread`, `starred`, `archive`, `annotated`, `untagged` |
| `q` | Full-text search; results are ranked when `sort` is `relevance` |
| `tag` | A tag slug |
| `sort` | `newest` (default), `oldest`, `title`, `shortest`, `longest`, `published`, or `relevance` while searching |
| `page`, `perPage` | Pagination; `perPage` defaults to 30, at most 100 |
| `minRead`, `maxRead` | Reading time in minutes, at your reading speed |
| `createdFrom`, `createdTo`, `publishedFrom`, `publishedTo` | Dates, `YYYY-MM-DD` |
| `domain`, `language`, `httpStatus` | Domain contains, language code, HTTP status |
| `notParsed`, `hasPreview`, `hasAnnotations`, `isShared` | `1` to require |
| `url` | Look up one address instead: `items` holds the saved entry, or is empty |

### `POST /api/entries`

```json
{ "url": "https://example.com/story", "title": "Optional", "tags": ["essays"], "starred": true, "archived": false, "content": "<article>Optional HTML</article>" }
```

Only `url` is required. Wallaby fetches and extracts the article unless `content` is supplied, which is sanitized like any saved HTML. Returns `201` with the new entry, or `200` with the existing one when the URL is already saved; its new tags are merged, and `archived`, `starred`, and `content` are applied when given. When Wallaby fetches the page and it answers with an HTTP error (`404`, `410`, `403`, `500`, and so on), after the Internet Archive fallback when it is enabled, nothing is saved and the response is `422` with code `page_unavailable`, an explanation in `message`, and the site's status in `details.status`. Supplied `content` is never checked this way.

#### Uploading a PDF

Send `multipart/form-data` with the file as `file` and, optionally, comma-separated `tags`:

```bash
curl -H "Authorization: Bearer wby_…" -F file=@report.pdf -F tags=research,reports https://wallaby.example/api/entries
```

The response is the same as for a URL: `201` with the new entry, or `200` with the existing one when the same file (by content) was uploaded before, after merging the new tags. Wallaby rebuilds headings and paragraphs from the PDF's text; every block of the article records the page it starts on as `data-page`, so a citation can name its page. The original file is kept and deleted with the entry.

| Status | Code | When |
|---|---|---|
| `413` | `pdf_too_large` | Over the size limit (50 MB) or the page limit (500 pages); operators change them with `WALLABY_PDF_MAX_BYTES` and `WALLABY_PDF_MAX_PAGES` |
| `415` | `pdf_invalid` | The file is not a PDF |
| `422` | `pdf_scanned` | The pages are images with no text layer: "This PDF is a scan; text recognition isn't supported yet". Nothing is saved |
| `422` | `pdf_invalid` | The PDF is damaged or password-protected |

### `GET /api/entries/:id/original`

Downloads the uploaded file of an entry, as `application/pdf` with its original name. `404` when the entry was not uploaded.

### `GET /api/entries/:id`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id`

`PATCH` accepts any of `title`, `tags` (replaces the set; `[]` clears it), `archived`, `starred`, and `shared` (creates or revokes the public link in `shareUrl`), and returns the entry. `DELETE` returns `204`.

### `POST /api/entries/:id/progress`

```json
{ "progress": 0.75, "archive": false }
```

Records how far the article has been read, as a fraction. Progress only moves forward unless it is reset to `0`. With `archive: true`, a finished article is archived. Returns `{ "id", "readingProgress", "archived" }`.

## Annotations

- `GET /api/entries/:id/annotations` lists an entry's highlights.
- `POST /api/entries/:id/annotations` adds one: `{ "text": "The note", "quote": "The highlighted words", "ranges": [{ "start": "/p[2]", "startOffset": 0, "end": "/p[2]", "endOffset": 24 }] }`. Returns `201`.
- `PATCH /api/annotations/:id` edits the note: `{ "text": "…" }`.
- `DELETE /api/annotations/:id` returns `204`.

An annotation is `{ "id", "entryId", "text", "quote", "ranges", "createdAt", "updatedAt" }`.

## Tags

- `GET /api/tags` returns `[{ "id", "label", "slug", "entryCount" }]`.
- `DELETE /api/tags/:id` removes a tag from every entry and returns `204`.

## Tagging rules

A rule tags matching entries automatically when they are saved or imported, for example `{ "rule": "domainName = \"example.com\" and readingTime >= 10", "tags": ["longreads"] }`.

- `GET /api/tagging-rules` lists rules as `[{ "id", "rule", "tags" }]`; `?download=1` returns the portable `[{ "rule", "tags" }]` file that **Settings** imports.
- `POST /api/tagging-rules` creates one and returns `201`.
- `PATCH /api/tagging-rules/:id` replaces its rule and tags.
- `DELETE /api/tagging-rules/:id` returns `204`.

## Feeds

Subscriptions to RSS and Atom feeds. New items are saved through the same import queue as library imports, so extraction, duplicate URLs, and tagging rules work as they do there. A feed is checked every hour with conditional requests (`ETag`, `Last-Modified`); after a failure the wait doubles, up to a day, and the error is kept on the feed until a check succeeds.

A feed:

```json
{
  "id": "cmx…",
  "url": "https://example.com/feed.xml",
  "siteUrl": "https://example.com/",
  "title": "Example blog",
  "tags": ["blogs"],
  "lastCheckedAt": "2026-12-14T08:00:00.000Z",
  "nextCheckAt": "2026-12-14T09:00:00.000Z",
  "error": null,
  "failures": 0,
  "createdAt": "2026-12-01T10:00:00.000Z"
}
```

- `GET /api/feeds` returns `{ "items": [feed] }`, by title.
- `POST /api/feeds` with `{ "url": "https://example.com/blog", "tags": ["blogs"] }` subscribes. `url` may be the feed or a page that links to it (`<link rel="alternate" type="application/rss+xml">`). The feed's 10 latest items are saved right away and older ones are skipped. Returns `201`, or `200` with the existing subscription. `422` with `feed_not_found` when there is no feed, or `feed_unavailable` when it could not be fetched.
- `DELETE /api/feeds/:id` unsubscribes and returns `204`. Entries already saved stay.
- `GET /api/feeds/opml` downloads every subscription as OPML 2.0.
- `POST /api/feeds/opml` subscribes to every feed of an OPML file (up to 500, folders flattened), sent as the XML body (`Content-Type: text/x-opml`, `text/xml`, or `application/xml`) or as the multipart field `file` with optional comma-separated `tags`. Returns `{ "added", "skipped", "items": [feed] }`; the worker checks the new feeds within a minute, each saving its 10 latest items.

## Studio

Summaries, questions, Studio documents, audio overview scripts, and illustrations are under `/api/ai/*` and `/api/entries/:id/summary`, with the reader's plan and credits applied. A feature outside the reader's plan answers `402` with `plan_required`, spent credits `402` with `credits_exhausted`, and a provider that is not set up `503`. Clients voice articles and audio overview scripts on the device. See [Wallaby Studio](AI_STUDIO.md#api).

### `GET /api/entries/:id/speech`

For apps that run the natural voice (Paradee-8M) on the device but cannot phonemize text, such as
the Android app: how to speak the entry's paragraphs, without the audio. Query: `voice` (`af_heart`,
`am_puck`, `bf_isabella`, or `bm_fable`; others fall back to `af_heart`), `from` (first paragraph,
default 0), and `count` (1–20, default 4). Paragraphs are the article's readable blocks in the order
the web reader reads them.

```json
{
  "entryId": "…",
  "model": "paradee-8m-v1.3",
  "voice": { "id": "af_heart", "index": 0 },
  "sampleRate": 24000,
  "paragraphCount": 12,
  "from": 0,
  "paragraphs": [{
    "index": 0,
    "text": "Tides rise twice a day.",
    "chunks": [{ "start": 0, "end": 23, "inputs": [[0, 62, 156, "…", 4, 0]], "aligned": true,
                 "words": [[0, 5, 1, 4, -1], "…"], "edges": [1, 19] }]
  }]
}
```

Each chunk is a sentence of at most 200 characters. Run the model once per row of `inputs`
(`input_ids`, with `voice` and `speed` inputs) and join the audio. Token indices count across the
rows. Each word is `[start, end, first, last, punct]`: its UTF-16 offsets in the paragraph, the
first and last token it is spoken in (-1 when unvoiced), and the punctuation token that times an
unvoiced word (-1 for none). Word times come from the model's per-token duration frames
(`/Clip_output_0`); `edges` are the first and last phoneme tokens. When `aligned` is false, time
the words in proportion to their length. Plans are valid only for the named `model`. A plan
without the natural voice answers `402` with `plan_required`; an entry in a language other than
English, `422` with `unsupported_language`.

## Health

`GET /api/health/live` and `GET /api/health/ready` need no token; see [Production operations](PRODUCTION.md#health-and-monitoring).
