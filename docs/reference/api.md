# API reference

The JSON API that the Android and iOS apps, the browser companion, and your own scripts use. It uses the same filters, search, and rules as the app, so a query here selects exactly what the library shows.

## Authentication

Create a personal token under **Settings → API access** and send it as a bearer token:

```bash
curl -H "Authorization: Bearer wby_…" https://wallaby.example/api/entries
```

Tokens are shown once and stored only as hashes. Revoke them in Settings; an emailed or administrator password reset revokes all of them, while changing the password with the current one keeps them. Requests from the signed-in app also work with its session, but a write that the browser marks as coming from another site is refused.

When you create a token in Settings you choose:

- **Access**: *Read and write* (the default, and what every token made before this choice existed has), or *Read only*. A read-only token may make `GET` and `HEAD` requests; any other method answers `403 insufficient_scope`. Use it for dashboards, backups, and scripts that only export.
- **Expiry**: never, 30 days, 90 days, or 1 year. An expired token answers `401 access_denied` like a revoked one.

The token list shows each token's access, when it was created and last used, and when it expires. Tokens issued by [`POST /api/tokens`](#post-apitokens) to the phone apps are read and write and expire after 365 days; the app then asks to sign in again. Turning two-step sign-in on or off, or a password reset, revokes every token.

### `POST /api/tokens`

Signs in with a username (or email) and password for a new personal token, the way the phone apps connect. It takes no `Authorization` header. The token is named after `deviceName` and listed under **Settings → API access**.

```json
{ "username": "reader", "password": "…", "deviceName": "Google Pixel 9 (Android app)" }
```

- `201 { "token": "wby_…" }`: signed in. The token is shown only in this response.
- `202 { "challenge": "…", "method": "TOTP" | "EMAIL", "destination": "r•••@example.com" }`: the account has two-step verification. Send `{ "challenge", "code", "deviceName" }` to the same endpoint with the code from the authenticator app, a recovery code, or the emailed code (`destination` is set for email). A challenge works once and expires like the web's.
- `400 invalid_request` for a body that is neither shape, `401 invalid_credentials` for a wrong username or password, `401 invalid_code` for a wrong or expired code, `429 rate_limited` after repeated failures (the same limits as signing in on the web), and `503 two_factor_unavailable` when the instance can't send the emailed code.

Unlike the rest of the API, this endpoint reads the body as JSON whatever its `Content-Type`, ignores unknown fields, and answers a body that is not JSON with `400 invalid_request` (not `invalid_json`). `deviceName` is 1–100 characters. Responses are never cached.

### `GET /api/me`

Returns the account the token belongs to, `{ "id": "…", "username": "reader" }`, never cached. The phone apps check it when connecting, so a connection to another account on the same instance never receives the previous account's offline changes or cached data.

## Conventions

- Bodies are JSON only (`Content-Type: application/json`); anything else returns `415`. Unknown fields are rejected, not ignored. The exceptions are file uploads (a PDF to `POST /api/entries` and an OPML file to `POST /api/feeds/opml`) and [`POST /api/tokens`](#post-apitokens).
- JSON bodies are limited to 64 KB, except saving an entry (`POST /api/entries`, 16 MB, room for captured page HTML) and annotations and book passages (512 KB). OPML uploads are limited to 2 MB and PDFs to the instance's PDF limit. A larger body answers `413 body_too_large` (or `opml_too_large`, `pdf_too_large`), with or without a `Content-Length`.
- Fields are camelCase; times are ISO 8601 strings; IDs are opaque strings.
- Every error has one shape, with a stable `code`:

```json
{ "error": { "code": "invalid_request", "message": "The request body or parameters are invalid", "details": [{ "path": "title", "message": "…" }], "requestId": "5d0c6f3e-…" } }
```

- Request ids: send `X-Request-Id` with each request, 8 to 64 letters, digits, or hyphens (a UUID works). The response echoes it in `X-Request-Id`; when the header is missing or malformed, the server makes one and returns that instead. Error bodies include it as `error.requestId`, and the server's log lines for the request carry it, so quote it when reporting a failure.

| Status | Codes |
|---|---|
| 400 | `invalid_request`, `invalid_json`, `invalid_url`, `too_many_ids` |
| 401 | `access_denied`, `invalid_credentials`, `invalid_code` |
| 402 | `plan_required`, `credits_exhausted` |
| 403 | `insufficient_scope` |
| 404 | `not_found` |
| 409 | `not_ready` |
| 413 | `body_too_large`, `pdf_too_large`, `opml_too_large`, `plan_too_large` |
| 415 | `unsupported_media_type`, `pdf_invalid` |
| 422 | `page_unavailable`, `pdf_scanned`, `pdf_invalid`, `feed_not_found`, `feed_unavailable`, `invalid_opml`, `quote_not_found`, `unsupported_language`, `declined` |
| 429 | `rate_limited`, `too_many_ai_requests` |
| 500 | `internal_error` |
| 502 | `provider_error`, `model_unavailable` |
| 503 | `two_factor_unavailable`, `unavailable` |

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
  "originalFile": null,
  "video": null,
  "createdAt": "2026-01-03T09:00:00.000Z",
  "updatedAt": "2026-01-03T09:00:00.000Z"
}
```

`video` is set for a YouTube video saved as its transcript: `{ "id": "dQw4w9WgXcQ", "seconds": 754 }` (`seconds` is null when YouTube didn't say). Its `content` puts each paragraph after a `<div class="transcript-time">` link to its moment in the video, outside the paragraph, so the link is neither read aloud nor part of a paragraph's index.


`listenParagraph` is the paragraph (an index into the speech paragraphs, from 0) that listening last reached on any device, and `listenedAt` when; both are `null` until the entry is listened to.

Images Wallaby downloaded with an article are on this instance, at `/media/<id>`, and are served only to their owner or for a shared entry. In `content` and `previewImage` they carry a signed link, `/media/<id>?access=…`, that loads without the token (a web view or offline download can use it as is) for one to two weeks; fetch the entry again for fresh links. Add `w=160`, `w=320` or `w=640` for a WebP thumbnail that wide (made once, then kept); other widths, and images a thumbnail can't be made from, are served as the original.

Add `include=content` to any entry request to receive the sanitized article HTML as `content`, with `contentVersion`, a short fingerprint of that HTML that changes with the text, its highlight marks, or its weekly image links. With `include=content&highlights=1` on `GET /api/entries/:id` (or on `GET /api/entries` with `ids`), the HTML is ready for a reader without JavaScript: each highlight is wrapped in `<mark class="wallaby-highlight" data-annotation-id="…" data-color="yellow">` (one mark per text run where a highlight crosses elements, such as into an `<em>`), and each readable block carries `data-paragraph="<index>"`, its index in `GET /api/entries/:id/paragraphs`. Only these marks and attributes are added; the article sanitizer keeps them.

### `GET /api/entries/:id/paragraphs`

Returns `{ "paragraphs": ["Heading", "First paragraph…"] }`: the article's readable blocks (headings, paragraphs, list items, quotes, captions, table cells) as plain text with whitespace collapsed, in reading order. This is the split the speech plan, highlight `anchors`, and translations index into. No plan is needed.

`originalFile` is set for an uploaded PDF: `{ "url": "/api/entries/cmx…/original", "name": "report.pdf" }`.

`snapshot` is set when the site refused Wallaby, had removed the page, or no longer answered, and the article was read from the Internet Archive instead: `{ "url": "https://web.archive.org/web/20240302101500id_/https://example.com/story", "capturedAt": "2024-03-02T10:15:00.000Z" }`. Refetching the entry clears it once the site serves the page again.

### `GET /api/entries`

Returns `{ "items": [entry], "page", "perPage", "total" }`.

| Parameter | Meaning |
|---|---|
| `view` | `all` (default), `unread`, `starred`, `archive`, `annotated`, `untagged`, or `reading` (unread articles started and not finished: progress over 2% and under 95%, the most recently read first unless `sort` is given) |
| `q` | Full-text search; results are ranked when `sort` is `relevance` |
| `tag` | A tag slug |
| `sort` | `newest` (default), `oldest`, `title`, `shortest`, `longest`, `published`, or `relevance` while searching |
| `page`, `perPage` | Pagination; `perPage` defaults to 30, at most 100 |
| `minRead`, `maxRead` | Reading time in minutes, at your reading speed |
| `createdFrom`, `createdTo`, `publishedFrom`, `publishedTo` | Dates, `YYYY-MM-DD` |
| `domain`, `language`, `httpStatus` | Domain contains, language code, HTTP status |
| `notParsed`, `hasPreview`, `hasAnnotations`, `isShared` | `1` to require |
| `url` | Look up one address instead: `items` holds the saved entry, or is empty |
| `ids` | Load these entries instead, comma-separated, at most 100, or 20 with `include=content` (more answers `400` with `too_many_ids`): `items` holds them in that order, leaving out unknown ones. The apps keep articles offline this way, with `include=content&highlights=1`. With `ids` and `include=content`, `include` may also name `paragraphs` (as `GET /api/entries/:id/paragraphs` gives them) and `annotations` (as `GET /api/entries/:id/annotations` gives them), comma-separated: `include=content,paragraphs,annotations` |
| `known` | With `ids` and `include=content`: `<id>:<contentVersion>` pairs, comma-separated, for articles whose text the client already has. An entry whose `contentVersion` is still the one given comes without `content` and `paragraphs` (its other fields, and `annotations` when asked, are sent) |

### `POST /api/entries`

```json
{ "url": "https://example.com/story", "title": "Optional", "tags": ["essays"], "starred": true, "archived": false, "content": "<article>Optional HTML</article>" }
```

Only `url` is required. Wallaby fetches and extracts the article unless `content` is supplied, which is sanitized like any saved HTML. Returns `201` with the new entry, or `200` with the existing one when the URL is already saved; its new tags are merged, and `archived`, `starred`, and `content` are applied when given. The address is saved without tracking parameters (`utm_*`, `fbclid`, `gclid`, …) or a plain `#fragment`, so the same article shared from different places is one entry; an address that an existing entry redirected to also counts as already saved. When Wallaby fetches the page and it answers with an HTTP error, after the Internet Archive fallback when it is enabled: a page that does not exist (`404`, `410`, other `4xx`) is not saved and the response is `422` with code `page_unavailable`, an explanation in `message`, and the site's status in `details.status`. A site that refuses Wallaby (`401`, `403`, `451`) or fails for now (`408`, `429`, `5xx`, or no answer) still gets the link saved: the entry has `extractionFailed: true` and no content, and the worker fetches failing sites again hourly for three days. Supplied `content` is never checked this way.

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

Instead of `tags`, a client that edits offline should send what changed, so tags another device added in the meantime are kept: `addTags` and `removeTags`, each a list like `tags` (up to 50 labels of up to 120 characters, or one comma-separated string):

```json
{ "addTags": ["long reads"], "removeTags": ["later"] }
```

Both are applied in one update. Tags are matched by slug, as when saving (`Later` removes `later`, and adding a label that differs only in case reuses the existing tag). Removing a tag the entry doesn't have is not an error, and a tag in both lists is removed. Sending `tags` together with `addTags` or `removeTags` answers `400` with `invalid_request`.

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

Exactly one of `entry` (the entry JSON above) and `artifact` (an [artifact](#post-apiaiartifacts), always an `audio_overview`) is set. `position` is the item's 0-based place in the queue.

- `GET /api/listen-queue` returns `{ "items": [item] }` in order.
- `POST /api/listen-queue` adds `{ "entryId": "…" }` or `{ "artifactId": "…" }`, with `"at": "end"` (the default) or `"next"` (the front). Returns `201` with the item, or `200` with the existing item when it is already queued; asking for it `next` moves it to the front.
- `POST /api/listen-queue/bulk` adds the newest unread articles not queued yet: `{ "view": "unread", "tag": "science", "limit": 20 }` (`tag` is optional, a slug or label; `limit` is 1–100, default 20). Returns `{ "added", "items" }` with the whole queue.
- `PATCH /api/listen-queue/:id` moves an item: `{ "index": 0 }` (0-based; past the end means last). Returns `{ "items" }`.
- `DELETE /api/listen-queue/:id` removes an item and `DELETE /api/listen-queue` clears the queue; both return `204`.

Deleting an entry or an audio overview removes its queue items. When a queued article is added, the worker makes its speech plan ahead of time for readers with the natural voice.

## Preferences

`GET /api/preferences` returns the preferences the apps share. `PATCH /api/preferences` changes any of them (a partial `briefing` or `review` is merged into the current one) and returns them all.

```json
{
  "autoArchiveListened": false,
  "keyboardShortcuts": true,
  "usageMetrics": true,
  "translationLanguage": "zh-CN",
  "briefing": { "enabled": true, "time": "06:30", "timezone": "Asia/Shanghai", "source": { "kind": "recent", "limit": 10 }, "length": 10 },
  "review": { "enabled": true, "perDay": 5, "inBriefing": false }
}
```

| Field | Meaning |
|---|---|
| `autoArchiveListened` | Archive an article once it has been listened to the end. |
| `keyboardShortcuts` | `true` (the default) turns on the web app's single-key keyboard shortcuts; `false` turns them off. |
| `usageMetrics` | `true` (the default) lets Wallaby record the reader's usage events for the instance's administrator. Setting it to `false` stops recording and deletes the events already recorded. See [Product metrics](../operations/metrics.md). |
| `translationLanguage` | The language for parallel translations, a BCP 47 tag (`400` otherwise). Until the reader sets it, it follows their interface language, or `zh-CN` when that is English. |
| `briefing` | The [daily briefing](#daily-briefing): `time` is `HH:MM` (24-hour) in the IANA `timezone`; `source.kind` is `recent` (saved in the last day), `unread` (newest unread), or `tag` (with `tag`); `source.limit` is 1–10; `length` is 5, 10, or 15 minutes. |
| `review` | [Highlight review](#highlight-review): `{ "enabled": true, "perDay": 5, "inBriefing": false }`. `perDay` is 1–10; with `inBriefing`, the daily briefing closes with one or two of the day's highlights at no extra charge. A partial one is merged. |

## Daily briefing

Each morning at the reader's `briefing.time`, the worker turns new articles (at most 10, never ones from an earlier briefing, and only as many as fit in one request) into an audio overview of the chosen length, in a notebook titled "Briefing YYYY-MM-DD" that is removed after a week, and puts it at the front of the listen queue. It is made at most once per local day and charged as an audio overview (20 credits). A day with nothing new is skipped without charge; without the plan or the credits it is skipped and says why; a failure is not charged and the next day tries again.

`GET /api/briefings/latest` returns the most recent one, or `{ "briefing": null }`:

```json
{ "briefing": { "id": "…", "date": "2026-12-14", "status": "ready", "reason": null, "minutes": 9, "notebookId": "…", "artifactId": "…", "entries": [{ "id": "…", "title": "…" }], "createdAt": "…" } }
```

`status` is `queued`, `running`, `ready`, `failed`, or `skipped`; `reason` explains a skipped or failed one (`no_new_articles`, `credits`, `plan`, `unavailable`, or a message). `minutes` is the requested length until the script exists, then its spoken length.

## Highlight review

A few old highlights come back each day. A highlight is first due a week after it was made. Answering `remembered` moves it up the intervals 1, 3, 7, 21, and 60 days (a first `remembered` waits 3); `again` brings it back in a day. The day's list holds the highlights due now, the longest due first, up to `review.perDay` less those already answered that day (in the briefing's time zone). Highlights without words (notes only) are left out.

`GET /api/review`:

```json
{ "enabled": true, "perDay": 5, "reviewed": 1, "items": [{ "annotation": { "id": "…", "quote": "…", "text": "", "anchors": [{ "paragraph": 4, "start": 0, "end": 52 }], "reviewInterval": 0, "reviewDueAt": "…" }, "entry": { "id": "…", "title": "…", "url": "…", "domain": "example.com" }, "paragraph": 4 }] }
```

`paragraph` is the readable paragraph the highlight starts in, to open the article there (null when it couldn't be placed). With review turned off, `enabled` is false and `items` empty.

`POST /api/review/:annotationId` with `{ "result": "remembered" | "again" }` returns `{ "id", "reviewInterval", "reviewDueAt" }`; `404` for a highlight that isn't the reader's.

## Annotations

- `GET /api/entries/:id/annotations` lists an entry's highlights, oldest first.
- `POST /api/entries/:id/annotations` adds one. Send the highlighted words with up to 32 characters of the article text before and after them, and optionally a note and a colour (`yellow`, the default, `green`, `blue`, `pink`, or `purple`):

  ```json
  { "quote": "The highlighted words", "prefix": "text just before ", "suffix": " and just after", "text": "The note", "color": "green" }
  ```

  The server finds the quote in the article's paragraphs, ignoring differences in whitespace and line breaks (also between paragraphs) and curly versus straight quotes and dashes; when the quote occurs more than once, the occurrence whose surroundings best match `prefix` and `suffix` wins, otherwise the first. A quote that is not in the article answers `422` with `quote_not_found`. The web reader also sends the DOM `ranges` it selected (`[{ "start": "1/0", "startOffset": 0, "end": "1/0", "endOffset": 24 }]`, child-index paths from the article root); they are kept only when the quote is outside the readable paragraphs. A note without a quote is allowed. Returns `201` and the annotation.
- `PATCH /api/annotations/:id` edits the note or colour: `{ "text": "…", "color": "blue" }` (either).
- `DELETE /api/annotations/:id` returns `204`.

An annotation is:

```json
{
  "id": "…", "entryId": "…", "text": "The note", "quote": "Twice a day", "color": "yellow",
  "ranges": [{ "start": "1/0", "startOffset": 24, "end": "1/0", "endOffset": 35 }],
  "anchors": [{ "paragraph": 1, "start": 24, "end": 35 }],
  "detached": false,
  "createdAt": "…", "updatedAt": "…"
}
```

`anchors` locate the quote in the paragraphs of `GET /api/entries/:id/paragraphs`: UTF-16 offsets `start`–`end` in paragraph `paragraph`, one anchor per paragraph when a highlight spans several, so apps can draw marks without DOM ranges. They are empty for a note whose quote is not in the article, and for highlights imported from other services.

When **Fetch again** replaces an article's content, each highlight's quote is found again in the new text (repeats told apart by the text that surrounded it before), and its `anchors` and `ranges` are updated, which counts as an edit for sync. A highlight whose quote is no longer in the article keeps its quote and note but gets `"detached": true` with empty `anchors` and `ranges`: list it, but don't draw it in the article (the web lists it with "Not found in the article's current text"). It is attached again if a later fetch brings the quote back. Readers should also check that stored offsets still cover the quote and otherwise find the quote in the text, as the web reader and `highlights=1` do, rather than marking other words.

### Sync and export

- `GET /api/annotations?since=2026-12-01T00:00:00.000Z` returns highlights created or edited after `since` (all of them without it), oldest change first, each with its `entry` (entry JSON without content), and the highlights deleted after `since`: `{ "items": [annotation & { "entry" }], "deleted": [{ "id": "…", "entryId": "…", "deletedAt": "…" }], "next": "…" }`. Pass `next` as the following `since`; a page holds at most 500 changes, and a script that repeats the call until `items` is empty has seen everything. Deletions are kept for 90 days, so a client away longer should start again without `since`. Answering a highlight review is not an edit. Highlights that go with a deleted article are not reported as deleted.
- `GET /api/entries/:id/annotations/export.md` downloads the article's highlights as Markdown: YAML front matter (title, URL, author, tags, saved date, Wallaby link), then each highlight as a block quote with its note and a link back to it in Wallaby (`/entries/:id#annotation-:annotationId`). The file drops straight into an Obsidian vault.
- `GET /api/annotations/export.zip` downloads every article with highlights, one Markdown file each.

Both exports use the reader's template from **Settings → Highlights export**: plain text with placeholders (`{{title}}`, `{{url}}`, `{{author}}`, `{{tags}}`, `{{saved}}`, `{{published}}`, `{{domain}}`, `{{wallaby_url}}`, `{{highlight_count}}`, and inside one `{{#highlights}}…{{/highlights}}` section `{{quote}}`, `{{note}}`, `{{color}}`, `{{created}}`, `{{link}}`). Substitution never runs code. Values are escaped for where they land: JSON-style quoted strings in the front matter, backslash-escaped Markdown (including Obsidian's `==`, `%%`, `#`, and `$`) in the body, and percent-encoded spaces and brackets in links. A multi-line note repeats its line's `>` and indentation, and a line whose placeholders are all empty is left out.

### Book passages

Passages from paper books (photographed in the apps, which read the page on the phone, or typed) are kept as highlights. Each book is one entry, addressed `https://book.wallaby.invalid/<hash of title and author>` and with `domainName` `"book"`; its text is the passages, in the order they were added, and it is never refetched.

- `POST /api/books/passages` `{ "title": "The Sea Around Us", "author": "Rachel Carson", "passage": "…", "page": 12, "note": "…" }` (`author`, `page` and `note` optional) adds the passage to the book with that title and author, ignoring case and spacing, creating it on its first passage, and highlights it with the note. Line breaks within the passage are joined, mending words hyphenated across lines; a blank line starts a new paragraph. A page is kept on the passage's paragraphs (`data-page`), so answers from Ask cite it. Returns `201` with `{ "book": { "id", "title", "author" }, "annotation": annotation }`; a passage the book already has a highlight for answers `200` with that highlight and adds nothing.
- `GET /api/books` lists the books passages were added to, most recently added to first: `{ "items": [{ "id", "title", "author", "passages", "updatedAt" }] }` (at most 50).

## Usage events

`POST /api/usage` `{ "events": [{ "kind": "listen_seconds", "entryId": "…", "value": 42 }] }` records up to 50 product events and returns `204`. Kinds: `listen_seconds` (`value` = seconds listened since the last report, at most 3,600; needs `entryId`), `listen_completed` (listening reached the end of the last paragraph; needs `entryId`), `opened` (an article was opened; needs `entryId`; repeats within 30 minutes count once), `saved` (counted once per article; the server already records saves made through the API), `studio_feature_used` (`feature` = a plan feature key; the server records the features it runs itself), and `briefing_opened`. Events about entries that are not the reader's are dropped, and nothing is recorded when the reader has turned `usageMetrics` off. Never send article content; the API accepts none. See [Product metrics](../operations/metrics.md) for what is kept and for how long.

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
- `POST /api/feeds/opml` subscribes to every feed of an OPML file (up to 500, folders flattened), sent as the XML body (`Content-Type: text/x-opml`, `text/xml`, or `application/xml`) or as the multipart field `file` with optional comma-separated `tags`. Returns `{ "added", "skipped", "items": [feed] }`; the worker checks the new feeds within a minute, each saving its 10 latest items. A file over 2 MB answers `413` with `opml_too_large`.

## Studio

Summaries, questions, Studio documents, audio overview scripts, illustrations, and translations are under `/api/ai/*` and `/api/entries/:id/summary`, with the reader's plan and credits applied. A feature outside the reader's plan answers `402` with `plan_required`, spent credits `402` with `credits_exhausted`, more than two AI calls in flight at once for the reader (answers being written and Studio items queued or running) `429` with `too_many_ai_requests`, and a feature whose provider is not set up on the instance `503` with `unavailable` (each with `details.feature`). When the provider fails the answer is `502` with `provider_error`, and when the model declines the request `422` with `declined`; neither is charged. Clients voice articles and audio overview scripts on the device ([Listening](../architecture/listening.md)).

### `POST /api/entries/:id/summary`

Returns the article's summary as an artifact whose `content` is `{ "tldr", "keyPoints": [], "questions": [] }`. A new summary is made during the request and returned with `200`; when another request is already making it, the answer is `202` with that artifact (poll `GET /api/ai/artifacts/:id`). It is made once; later requests return it free. A summary that fails answers `502` with `provider_error`.

### `POST /api/ai/artifacts`

`{ "kind", "entryId" | "notebookId", "language"?, "regenerate"? }` queues a Studio document (`briefing`, `study_guide`, `faq`, `timeline`, `mind_map`), an `audio_overview` script, an `illustration`, or, for one entry, a `summary` or a `translation` (below). It returns `202` with the queued artifact, which starts at once. The same request while one is still queued or running returns that one (`202`). A `summary` or `translation` that already exists is returned with `200` instead of being made again, unless `regenerate` is `true`.

- `GET /api/ai/artifacts/:id` reports an artifact's `status` and, when ready, its `content` (an audio overview's `content.segments` are the turns to voice).
- `GET /api/ai/artifacts?entryId=…` or `?notebookId=…` (exactly one) lists what was made for that entry or notebook, newest first, at most 100: `{ "items": [artifact] }`.
- `DELETE /api/ai/artifacts/:id` deletes an artifact (and an illustration's image) and returns `204`.
- `GET /api/ai/artifacts/:id/media` serves an illustration to its owner.

### `POST /api/ai/ask`

Asks about one article (`entryId`), one notebook (`notebookId`), or the reader's library
(`library`), exactly one of them:

```json
{ "library": { "tag": "climate", "since": "2026-11-01" }, "question": "What did I save about heatwaves?", "threadId": "…" }
```

`library.tag` (a tag label or slug) and `library.since` (a date or ISO timestamp, compared with
when the entry was saved) are optional. `threadId` continues that conversation (`404` when it is
not the reader's conversation about the same target); without it, the latest conversation about
the target continues. `question` is at most 4,000 characters (`400` with `invalid_request`
otherwise). A library question costs the `library_ask` credits, others the `ask` credits.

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

### `GET /api/entries/:id/speech`

For apps that run the natural voice on the device but cannot phonemize text, such as the Android
and iOS apps: how to speak the entry's paragraphs, without the audio. English articles are planned
for Paradee-8M, which the apps ship; Chinese ones (`zh`, `zh-*`) for Kokoro-82M v1.1-zh, which
they download. Query: `voice`, one voice id or one per language separated by a comma
(`af_heart,zf_001`; the first the article's model has wins), `from` (first paragraph, default 0),
and `count` (1–20, default 4), or `all=1` for every paragraph (`from` is then 0). English voices
are `af_heart`, `am_puck`, `bf_isabella`, and `bm_fable` (default `af_heart`); Chinese voices are
`zf_001`, `zf_002`, `zf_003`, `zm_009`, `zm_010`, and `zm_011` (default `zf_001`). Paragraphs are
the article's readable blocks in the order the web reader reads them.

```json
{
  "entryId": "…",
  "language": "en",
  "model": "paradee-8m-v1.3",
  "voice": { "id": "af_heart", "index": 0 },
  "voices": ["af_heart", "am_puck", "bf_isabella", "bm_fable"],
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

Each English chunk is a sentence of at most 200 characters. Run the model once per row of `inputs`
(`input_ids`, with `voice` and `speed` inputs) and join the audio. Token indices count across the
rows. Each word is `[start, end, first, last, punct]`: its UTF-16 offsets in the paragraph, the
first and last token it is spoken in (-1 when unvoiced), and the punctuation token that times an
unvoiced word (-1 for none). Word times come from the model's per-token duration frames
(`/Clip_output_0`); `edges` are the first and last phoneme tokens. When `aligned` is false, time
the words in proportion to their length. Plans are valid only for the named `model`. A plan
without the natural voice answers `402` with `plan_required`; an entry in a language other than
English or Chinese, `422` with `unsupported_language`.

A Chinese plan has `"language": "zh"`, `"model": "kokoro-82m-v1.1-zh-int8"`, and the files to fetch
before speaking:

```json
"download": {
  "model": { "url": "/api/speech-models/kokoro-82m-v1.1-zh-int8/model.onnx", "sha256": "58b9b997…", "bytes": 127356504 },
  "voice": { "url": "/api/speech-models/kokoro-82m-v1.1-zh-int8/voices/zf_001.bin", "sha256": "0a89ec12…", "bytes": 522240 },
  "browserModel": { "url": "/api/speech-models/kokoro-82m-v1.1-zh-int8/model-fp32.onnx", "sha256": "94b97394…", "bytes": 339369442 }
}
```

Its chunks are clauses of at most 48 characters, and each "word" is one character (a numeral such
as `2024` or a Latin word is one entry; an erhua 儿 shares the character before it). Run the model
once per row with `input_ids`, `style` (row *n* of the voice file, a float32 [510, 1, 256] table,
for a row of *n* tokens without its two pads), and `speed`; its `duration` output is int64 frames
of 600 samples per token, pads included, and times the characters the same way. Keep a
downloaded file only when its SHA-256 matches.

### `GET /api/speech-models/:model/:file`

A file of a downloadable voice model, named in a plan's `download`. The first request for a file
fetches it from the model's pinned Hugging Face revision (or `WALLABY_SPEECH_MODEL_MIRROR`) into
`WALLABY_SPEECH_MODEL_DIR`, checks its SHA-256, and keeps it, so it can take a minute; later
requests stream the kept copy. The response carries `x-content-sha256` and an `ETag` of the hash
(`If-None-Match` answers `304`). Open to the same accounts as speech plans; `404` for a file no
model has, `502` with `model_unavailable` when the server could not fetch or check it.

Plans are cached per entry, voice, model, and the SHA-256 of the article's paragraphs: in memory
for the 200 most recent articles and gzipped in the database, so a refetched article with new text
gets a new plan and a deleted one takes its plans with it. Each response has an `ETag` covering the
text, voice, model, and range; send it back as `If-None-Match` and an unchanged plan answers `304`
with no body. A whole-article plan over 2 MB of JSON answers `413` with `plan_too_large`; page
through it with `from` and `count` instead.

Planning English is slow the first time, which is why plans are cached and made ahead of time; see
[Listening → Speech plans](../architecture/listening.md#speech-plans) for measured times.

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

`GET /api/health/live` and `GET /api/health/ready` need no token; see [Production operations](../operations/production.md#health-and-monitoring).
