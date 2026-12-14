# Wallaby

Wallaby is a self-hosted read-it-later app: save articles, read them in a calm reader, highlight what matters, and keep your library portable. It is built with Next.js, Auth.js, and Prisma, with its own TypeScript extraction engine for pulling readable content from the web.

Coming from wallabag, Pocket, Instapaper, Omnivore, Pinboard, or browser bookmarks? Import their export files under **Import & export**; your tags, read and starred state, dates, and wallabag annotations come with you.

## What it does

- Save a URL from the library, a bookmarklet, the installed app's share sheet, the [Android and iOS apps](apps/mobile/README.md), or the Chrome and Firefox [browser companion](apps/extension/README.md); Wallaby fetches it safely, extracts a readable copy, and saving a known URL merges its new tags instead of duplicating it
- Unread, archive, starred, all, annotated, tag, and untagged views, sortable by saved date, title, reading time, or publication date, in a one-click list or grid layout
- Ranked full-text search with prefix and quoted-phrase matching, highlighted snippets, and advanced filters for reading time, dates, domain, language, and extraction state
- A responsive reader with typography preferences, reading progress and resume, highlights with notes, previous/next stepping through the list it was opened from, and public share links
- Tags with autocomplete, a searchable tag index, bulk actions with undo, and automatic tagging rules
- Light, dark, and system themes applied before first paint; a keyboard layer; an installable app with an offline shell that never caches saved articles
- Highlight exports for Obsidian and other note-taking apps: Markdown with YAML front matter per article or all at once as a ZIP, from a template you can edit, plus an incremental `GET /api/annotations?since=` for sync scripts
- Private Atom and RSS feeds, personal API tokens, and a small [JSON API](docs/API.md)
- Upload PDFs (drag one onto the save form): headings and paragraphs are rebuilt from the text, running headers and page numbers dropped, two-column papers read column by column, and the original file kept for download
- Subscribe to RSS and Atom feeds, found from a site's address, with OPML import and export; new articles arrive in the library within the hour
- Read newsletters from a dedicated IMAP mailbox, without their tracking pixels and unsubscribe footers
- Imports run as durable background jobs; exports in JSON, CSV, XML, Markdown, text, EPUB 3, and multilingual PDF follow the current view and filters
- Optional local copies of article images with byte, pixel, and count quotas
- Listen to any article with read-along highlighting, using the browser's voices; queue articles to play one after another, pick up where you stopped on any device, and set a sleep timer
- Product metrics that stay on the instance: administrators see weekly listening, reading, and upgrade trends; readers can opt out, and no article content is recorded (see [Product metrics](docs/METRICS.md))
- **Wallaby Studio** (optional subscription): summaries, questions answered with citations about an article, a notebook, or your whole library, parallel translations paragraph by paragraph, notebooks across many articles, briefing docs, study guides with quizzes, FAQs, timelines, mind maps, a natural voice that runs on your device with word-by-word read-along (English, and Chinese with character-by-character read-along), two-host audio overviews, and illustrations; the server works with Anthropic, Azure OpenAI, or any OpenAI-compatible model. See [Wallaby Studio](docs/AI_STUDIO.md) for plans, billing with Stripe, and provider setup

## Accessibility

Wallaby aims to be a primary reading tool for people who use screen readers, magnifiers, the keyboard, or who have dyslexia.

- The library, reader, Studio panel, and settings are checked with [axe](https://github.com/dequelabs/axe-core) in the end-to-end suite (`apps/web/e2e/accessibility.spec.ts`), in light and dark themes, and must have no critical or serious WCAG 2.1 A/AA findings
- Everything works from the keyboard: a skip link, visible focus outlines, the reader's Notes and Assistant tabs follow the WAI-ARIA tabs pattern (arrow keys, Home, End), and **?** lists the shortcuts
- Listening announces state changes through a polite live region — started, paused, resumed, finished, stopped, voice switched, and "preparing the natural voice" — but never each word or paragraph, so a screen reader is not talked over
- Reader options in **Settings → Reading & library**, saved with your account: typeface (serif, sans serif, [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/), or [OpenDyslexic](https://opendyslexic.org/)), text size, line height, letter spacing (word spacing grows with it), reader width, and a cream, blue, green, or grey background tint with matching dark-theme versions
- Both extra typefaces are bundled from Fontsource under the SIL Open Font Licence 1.1 and are only downloaded by browsers when a reader picks them

Known limits:

- axe finds only part of what matters; Wallaby has not yet had a full manual screen-reader audit
- Article content is the publisher's markup after sanitizing: missing alt text, empty headings, or poor table structure in the original stay as they are
- Highlights are created by selecting text with a pointer or the browser's caret-browsing mode; there is no dedicated keyboard command for it yet
- The word-by-word highlight of the natural voice is visual only; screen readers hear the audio itself
- Studio illustrations are images without generated descriptions

## Security

- Accounts are created by an administrator; there is no public sign-up. A new instance is claimed with a one-time code that only its server log shows
- Authenticator-app or email two-factor authentication, single-use recovery codes, and revocable 15-day trusted devices
- Email password reset by single-use 30-minute link; a reset signs out every device and revokes API tokens, because recovery assumes the account may have been compromised. A password change made with the current password keeps connected apps working
- Every outbound fetch, feed checks included, is limited to public addresses, checked again on the connection itself so a DNS answer that changes between lookups cannot reach internal services
- Saved HTML is sanitized before it is stored, including content supplied by imports and the browser companion
- The API takes JSON only and refuses cookie-authenticated writes from other sites; tokens, reset links, and recovery codes are stored only as hashes; publication logins are encrypted with AES-256-GCM

## Local setup

Requirements: Node.js 22.12 or newer and npm 10 or newer. The container and CI use Node.js 24.

```bash
cp apps/web/.env.example apps/web/.env
npm install
npm run db:setup
npm run dev
```

Open `http://localhost:3000`. A new instance has no accounts, so Wallaby opens **First-run setup**: enter the one-time setup code printed in the server output (look for `setup.code_issued`), then choose the administrator's username and a password of at least 16 characters. The code expires after 24 hours, and restarting prints a new one; once an administrator exists, setup is closed. Create more accounts under **Administration**.

For automated deployments, create the administrator from the command line instead; running it again never resets an existing administrator:

```bash
read -rsp "Administrator password (16+ characters): " BOOTSTRAP_ADMIN_PASSWORD; echo
export BOOTSTRAP_ADMIN_PASSWORD
npm run users:bootstrap
unset BOOTSTRAP_ADMIN_PASSWORD
```

Set `BOOTSTRAP_ADMIN_USERNAME` to choose a username other than `admin`.

Replace `AUTH_SECRET` and `SITE_CREDENTIALS_KEY` before using Wallaby outside local development. `SITE_CREDENTIALS_KEY` must decode to exactly 32 random bytes. Authenticator-app 2FA uses `TWO_FACTOR_KEY` when provided, or a key derived from a strong `AUTH_SECRET`; email 2FA and password reset need the `TWO_FACTOR_SMTP_*` and `TWO_FACTOR_EMAIL_FROM` settings in `apps/web/.env.example`. Reset links are built only from `AUTH_URL`. SQLite is the local default; production uses PostgreSQL (see [Production operations](docs/PRODUCTION.md#database-providers)). For the shared Azure VM deployment, see [VM deployment](docs/VM_DEPLOYMENT.md).

## Verification

```bash
npm run verify
npm run release
```

`verify` runs lint, types, unit tests, the site-config corpus check, the extension build and lint, and a production build. `release` adds the browser suite, the production dependency audit, schema validation, and the container and PostgreSQL checks that CI runs before deploying.

## Operations

Imports are stored before processing begins. Run one worker beside the web app:

```bash
npm run import:worker
```

`npm run import:worker:once` claims at most one job, for schedulers. Claims renew every 30 seconds, abandoned claims are recovered after five minutes, and every job and item has a bounded retry budget. The same worker runs Wallaby Studio's queued work, checks every five minutes for readers whose daily briefing is due, and makes speech plans for queued articles ahead of listening.

Operator commands use the same persistence and extraction code as the app. A user can be named by username, email address, or ID:

```bash
npm run import:file -- admin ./wallabag.json --importer=wallabag
npm run import:url -- admin https://example.com/story --tags=research,web
npm run export:library -- admin ./library.json
npm run entries:reload -- admin --only-not-parsed --yes
npm run entries:dedupe -- admin
npm run entries:remove-error-pages -- --write
npm run tag:all -- admin
npm run images:cleanup -- --dry-run
npm run maintenance:prune -- --dry-run
```

Importer names match the import page: `auto`, `wallaby`, `wallabag`, `pocket`, `instapaper`, `shaarli`, `browser`, `pinboard`, `omnivore`, and `elcurator`. Add `--mark-as-read` to archive everything imported, `--no-fetch` to keep only the content in the file, and `--queue-only` to leave the job for a worker. Exports refuse to overwrite a file unless `--force` is given. Duplicate cleanup keeps the oldest entry and merges status, tags, and annotations into it. Wallaby refuses to save a page that answers with an HTTP error; `entries:remove-error-pages` lists entries saved from such pages before that check (status 400 or above), for one user or everyone, and deletes them with their images when given `--write`. `maintenance:prune` removes expired sign-in, two-factor, reset, and API credentials, stale throttle counters, the item payloads of imports finished more than 30 days ago, and usage events older than 90 days after adding them to the daily totals ([Product metrics](docs/METRICS.md)); a continuous worker runs it hourly.

Local image copies are enabled under **Administration**. Point `WALLABY_MEDIA_DIR` at a persistent writable volume first. Images are re-encoded, held to instance quotas, and served from `/media/:id`; EPUB exports include them.

## Extractor

`@wallaby/extractor` is usable on its own:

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

It ships the CC0 site configs from [graby-site-config](https://github.com/j0k3r/graby-site-config), 2,037 of its 2,059 (configs for sites that no longer exist are deleted), with XPath rules, metadata extraction, Readability fallback, multipage handling, sanitization, and SSRF-aware fetching. Every directive those configs use is either implemented or documented as not applicable. When a site refuses the server, has removed a page, or no longer answers, Wallaby reads the page from its latest Internet Archive capture and says so in the reader; set `WALLABY_ARCHIVE_FALLBACK=false` to never contact the archive. Its tests live in `packages/extractor/tests`, and `npm run test:site-configs` reconciles the config corpus. `npm run site-configs:refresh` mirrors a newer upstream commit and reports what changed; `npm run site-configs:retire` finds configs whose sites are gone and deletes them; `npm run site-configs:live` checks each config's upstream test phrases against the live pages. The behavior map is in [the extraction engine map](docs/EXTRACTOR.md).

## Architecture

Wallaby is an npm workspaces monorepo. Run every command below from the repository root; workspace commands are forwarded to the right package.

- `apps/web/` — the Next.js server (`@wallaby/web`)
  - `app/` — App Router pages, server actions, exports, feeds, and the JSON API
  - `auth.ts` and `proxy.ts` — Auth.js configuration and route protection
  - `prisma/schema.prisma` — users, entries, tags, annotations, preferences, credentials, rules, API tokens, and import jobs
  - `lib/entries.ts` — the boundary between extraction and persistence
  - `scripts/` — operator commands, and the build and verification tooling
  - `e2e/` — the Playwright end-to-end suite
- `apps/extension/` — the Chrome and Firefox companion (`@wallaby/extension`); `npm run extension:build` writes `apps/extension/dist/`
- `apps/mobile/` — the native mobile clients (Gradle and Xcode, outside the npm workspaces):
  - `shared/` — Kotlin Multiplatform core: API client, library, reader document, and the natural voice
  - `android/` — the Android app, Kotlin and Jetpack Compose
  - `ios/` — the iOS app, SwiftUI on the shared core
- `packages/extractor/` — the framework-independent extraction engine
- `packages/extractor-site-config/` — host extraction definitions from the CC0 corpus
- `packages/shared/` — code shared by the server and the companion, such as entry URL normalization
- `deploy/` — the VM deployment script and its Compose file
- `docs/` — API reference, extraction map, and operations guides

The interface uses Mona Sans, Noto Sans SC, and JetBrains Mono, self-hosted through Fontsource under the SIL Open Font License, so readers never contact a font CDN. License texts ship in [apps/web/public/font-licenses.txt](apps/web/public/font-licenses.txt).
