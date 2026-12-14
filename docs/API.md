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
| 413 | `plan_too_large` |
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
  "listenParagraph": 3,
  "listenedAt": "2026-01-04T07:10:00.000Z",
  "extractionFailed": false,
  "snapshot": null,
  "shareUrl": null,
  "createdAt": "2026-01-03T09:00:00.000Z",
  "updatedAt": "2026-01-03T09:00:00.000Z"
}
```

`listenParagraph` is the paragraph (an index into the speech paragraphs, from 0) that listening last reached on any device, and `listenedAt` when; both are `null` until the entry is listened to.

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
{ "progress": 0.75, "paragraph": 12, "archive": false }
```

Records how far the article has been read or listened to; send `progress`, `paragraph`, or both. `progress` is a fraction and only moves forward unless it is reset to `0`. `paragraph` is the speech paragraph listening has reached (from 0); it is stored as given, so it may move back, sets `listenedAt`, and moves `readingProgress` forward to `paragraph / paragraphCount` when that is further along. Report the paragraph count itself when an article has been listened to the end: that finishes it. With `archive: true`, a finished article is archived (clients send it when the reader's `autoArchiveListened` preference is on). Returns `{ "id", "readingProgress", "archived", "listenParagraph", "listenedAt" }`; `400` without either field.

## Listen queue

Articles and audio overviews to listen to one after another, shared by every device. An item:

```json
{ "id": "…", "position": 0, "addedAt": "2026-01-03T09:00:00.000Z", "entry": { "id": "…", "title": "…" }, "artifact": null }
```

Exactly one of `entry` (the entry JSON above) and `artifact` (an [artifact](AI_STUDIO.md#api), always an `audio_overview`) is set. `position` is the item's 0-based place in the queue.

- `GET /api/listen-queue` returns `{ "items": [item] }` in order.
- `POST /api/listen-queue` adds `{ "entryId": "…" }` or `{ "artifactId": "…" }`, with `"at": "end"` (the default) or `"next"` (the front). Returns `201` with the item, or `200` with the existing item when it is already queued; asking for it `next` moves it to the front.
- `POST /api/listen-queue/bulk` adds the newest unread articles not queued yet: `{ "view": "unread", "tag": "science", "limit": 20 }` (`tag` is optional, a slug or label; `limit` is 1–100, default 20). Returns `{ "added", "items" }` with the whole queue.
- `PATCH /api/listen-queue/:id` moves an item: `{ "index": 0 }` (0-based; past the end means last). Returns `{ "items" }`.
- `DELETE /api/listen-queue/:id` removes an item and `DELETE /api/listen-queue` clears the queue; both return `204`.

Deleting an entry or an audio overview removes its queue items. When a queued article is added, the worker makes its speech plan ahead of time for readers with the natural voice.

## Preferences

`GET /api/preferences` returns the preferences the apps share; `PATCH /api/preferences` changes any of them (a partial `briefing` is merged into the current one) and returns them all.

```json
{
  "autoArchiveListened": false,
  "briefing": { "enabled": true, "time": "06:30", "timezone": "Asia/Shanghai", "source": { "kind": "recent", "limit": 10 }, "length": 10 }
}
```

`autoArchiveListened` archives an article once it has been listened to the end. `briefing` is the [daily briefing](#daily-briefing): `time` is `HH:MM` (24-hour) in the IANA `timezone`; `source.kind` is `recent` (saved in the last day), `unread` (newest unread), or `tag` (with `tag`); `source.limit` is 1–10; `length` is 5, 10, or 15 minutes.

## Daily briefing

Each morning at the reader's `briefing.time`, the worker turns new articles (at most 10, never ones from an earlier briefing, and only as many as fit in one request) into an audio overview of the chosen length, in a notebook titled "Briefing YYYY-MM-DD" that is removed after a week, and puts it at the front of the listen queue. It is made at most once per local day and charged as an audio overview (20 credits). A day with nothing new is skipped without charge; without the plan or the credits it is skipped and says why; a failure is not charged and the next day tries again.

`GET /api/briefings/latest` returns the most recent one, or `{ "briefing": null }`:

```json
{ "briefing": { "id": "…", "date": "2026-12-14", "status": "ready", "reason": null, "minutes": 9, "notebookId": "…", "artifactId": "…", "entries": [{ "id": "…", "title": "…" }], "createdAt": "…" } }
```

`status` is `queued`, `running`, `ready`, `failed`, or `skipped`; `reason` explains a skipped or failed one (`no_new_articles`, `credits`, `plan`, `unavailable`, or a message). `minutes` is the requested length until the script exists, then its spoken length.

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

Summaries, questions, Studio documents, audio overview scripts, and illustrations are under `/api/ai/*` and `/api/entries/:id/summary`, with the reader's plan and credits applied. A feature outside the reader's plan answers `402` with `plan_required`, spent credits `402` with `credits_exhausted`, and a provider that is not set up `503`. Clients voice articles and audio overview scripts on the device. See [Wallaby Studio](AI_STUDIO.md#api).

### `GET /api/entries/:id/speech`

For apps that run the natural voice (Paradee-8M) on the device but cannot phonemize text, such as
the Android app: how to speak the entry's paragraphs, without the audio. Query: `voice` (`af_heart`,
`am_puck`, `bf_isabella`, or `bm_fable`; others fall back to `af_heart`), `from` (first paragraph,
default 0), and `count` (1–20, default 4), or `all=1` for every paragraph (`from` is then 0).
Paragraphs are the article's readable blocks in the order the web reader reads them.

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

Plans are cached per entry, voice, model, and the SHA-256 of the article's paragraphs: in memory
for the 200 most recent articles and gzipped in the database, so a refetched article with new text
gets a new plan and a deleted one takes its plans with it. Each response has an `ETag` covering the
text, voice, model, and range; send it back as `If-None-Match` and an unchanged plan answers `304`
with no body. A whole-article plan over 2 MB of JSON answers `413` with `plan_too_large`; page
through it with `from` and `count` instead.

Planning is slow the first time, which is why plans are cached and the worker makes them for
queued articles ahead of time. Measured with `npx tsx scripts/speech-plan-benchmark.ts` on the development VM (Node 26): an article of 240 paragraphs (63,852 characters) took 73.5 s to plan for the
first time (about 306 ms a paragraph: eSpeak-NG in WebAssembly synthesizes each sentence to read its
phonemes) and made 568 KB of plan JSON, 27 KB gzipped. Reading it back from the database's gzipped
copy took 9 ms, and a request answered from memory takes well under 50 ms.

### `GET /api/ai/artifacts/:id/speech`

Speech plans for every turn of the reader's own ready audio overview, so an app can perform the
script with the natural voice: the host speaks with `af_heart` and the guest with `bm_fable`, as on
the web. Same entitlement and `ETag`/`304` as the entry plan; `400` for another kind of artifact,
`409` with `not_ready` while it is being made.

```json
{
  "artifactId": "…", "model": "paradee-8m-v1.3", "sampleRate": 24000,
  "voices": { "host": { "id": "af_heart", "index": 0 }, "guest": { "id": "bm_fable", "index": 3 } },
  "turns": [{ "index": 0, "speaker": "host", "voice": { "id": "af_heart", "index": 0 }, "paragraph": { "index": 0, "text": "…", "chunks": ["…"] } }]
}
```

## Health

`GET /api/health/live` and `GET /api/health/ready` need no token; see [Production operations](PRODUCTION.md#health-and-monitoring).
