# Wallaby API

A small JSON API for your own scripts and the browser companion. It uses the same filters, search, and rules as the app, so a query here selects exactly what the library shows.

## Authentication

Create a personal token under **Settings → API access** and send it as a bearer token:

```bash
curl -H "Authorization: Bearer wby_…" https://wallaby.example/api/entries
```

Tokens are shown once and stored only as hashes. Revoke them in Settings; an emailed or administrator password reset revokes all of them. Requests from the signed-in app also work with its session, but a write that the browser marks as coming from another site is refused.

## Conventions

- Bodies are JSON only (`Content-Type: application/json`); anything else returns `415`. Unknown fields are rejected, not ignored.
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
| 415 | `unsupported_media_type` |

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
  "createdAt": "2026-01-03T09:00:00.000Z",
  "updatedAt": "2026-01-03T09:00:00.000Z"
}
```

Add `include=content` to any entry request to receive the sanitized article HTML as `content`.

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

## Studio

Summaries, questions, Studio documents, audio overview scripts, illustrations, and translations are under `/api/ai/*` and `/api/entries/:id/summary`, with the reader's plan and credits applied. A feature outside the reader's plan answers `402` with `plan_required`, spent credits `402` with `credits_exhausted`, and a provider that is not set up `503`. Clients voice articles and audio overview scripts on the device. See [Wallaby Studio](AI_STUDIO.md#api).

### `POST /api/ai/ask`

Asks about one article (`entryId`), one notebook (`notebookId`), or the reader's library
(`library`), exactly one of them:

```json
{ "library": { "tag": "climate", "since": "2026-11-01" }, "question": "What did I save about heatwaves?", "threadId": "…" }
```

`library.tag` (a tag label or slug) and `library.since` (a date or ISO timestamp, compared with
when the entry was saved) are optional. `threadId` continues that conversation (`404` when it is
not the reader's conversation about the same target); without it, the latest conversation about
the target continues. A library question costs the `library_ask` credits, others the `ask` credits.

The response is newline-delimited JSON: `{ "type": "delta", "text" }` while the answer is
written, then `{ "type": "done", "threadId", "message" }`, or `{ "type": "error", "message" }`.
Refusals before the first word are ordinary HTTP errors (`402`, `503`, …). A message is
`{ "id", "role": "assistant", "content", "sources": [{ "n", "entryId", "title", "paragraph" }], "createdAt" }`;
`[n]` in `content` cites source `n`. For library questions each source is one paragraph and
`paragraph` is its 0-based index in the article's paragraphs (the same split as the speech plan,
annotation anchors, and translations), so a client can open the article there (the web uses
`/entries/<id>#paragraph-<index>`); for articles and notebooks it is `null`. When nothing in the
library matches, the answer says so, cites nothing, and is not charged.

### `GET /api/ai/ask`, `DELETE /api/ai/ask`

`?entryId=…`, `?notebookId=…`, or `?library=1` (optionally `&tag=<label>`, one conversation per
tag) names a conversation. `GET` returns
`{ "threadId": string | null, "messages": [{ "id", "role": "user" | "assistant", "content", "sources", "createdAt" }] }`,
oldest first (user messages have no sources); `DELETE` clears it and returns `204`.

### `POST /api/ai/artifacts` with `kind: "translation"`

`{ "kind": "translation", "entryId": "…", "language": "zh-CN" }` (language optional: the reader's
`translationLanguage`) returns the translation of the entry into that language: `200` with the
cached one when it exists, otherwise `202` with a queued artifact to poll at
`GET /api/ai/artifacts/:id`. When ready, `content` is
`{ "language": "zh-CN", "paragraphs": ["…"] }`, one string per paragraph of the article
(`articleParagraphs`, the speech plan's paragraphs). It costs 2 credits per 5,000 characters of
text (at least 2), charged once when it completes; the artifact's `credits` is the price. A job
whose paragraphs could not be kept aligned fails with an `error` and is not charged.

### `GET /api/ai/status`

`{ "plan", "status", "credits": { "monthly", "used", "left", "renewsAt" }, "features": { "<key>": { "included", "available", "credits", "perCharacters"? } } }`
for every feature key: `summary`, `ask`, `library_ask`, `studio`, `translation` (with
`perCharacters: 5000`), `narration`, `audio_overview`, `briefing`, `illustration`.

### `GET /api/preferences`, `PATCH /api/preferences`

`GET` returns the reader's app preferences, `{ "translationLanguage": "zh-CN" }`; `PATCH` takes
any subset and returns the full object. `translationLanguage` is a BCP 47 tag (`400` otherwise);
until the reader sets it, it follows their interface language, or `zh-CN` when that is English.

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
