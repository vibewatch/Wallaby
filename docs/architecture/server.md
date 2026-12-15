# Server

The server is a single Next.js 16 application in `apps/web`, with a worker
process started from the same code. Pages render on the server and change data
through server actions. Every other client uses the [JSON API](../reference/api.md)
under `app/api/`. Both paths call the same functions in `lib/`, so a rule such
as "saving a known URL merges its tags" lives in one place.

```mermaid
flowchart TB
  subgraph Entry points
    P[Pages and server actions<br/>app/entries/**, app/studio/**]
    R[JSON API<br/>app/api/**]
    C[Operator commands<br/>scripts/*.ts]
    WK[Worker<br/>scripts/import-worker.ts]
  end
  subgraph lib
    E[entries.ts<br/>extraction to persistence]
    Q[import-queue.ts, feeds/, newsletters/]
    AI[ai/<br/>llm, prompts, sources, artifacts, translation, library]
    LS[listening/<br/>speech plans, queue, progress]
    BL[billing/<br/>plans, entitlements, Stripe]
    AU[api-auth.ts, two-factor.ts,<br/>password-reset.ts, auth-throttle.ts]
    US[usage.ts<br/>product metrics]
  end
  X[@wallaby/extractor]
  DB[(Prisma)]
  P --> E & AI & LS & BL
  R --> AU --> E & AI & LS
  C --> E & Q
  WK --> Q & AI & LS
  E --> X
  E & Q & AI & LS & BL & US --> DB
```

## Layout

| Path | What it holds |
| --- | --- |
| `app/` | App Router routes: the library (`entries/`), the reader (`entries/[id]`), Studio, settings, administration, `api/`, feeds, exports, and share links |
| `lib/` | Domain modules, one concern per file; client-safe helpers sit beside them |
| `components/` | React components; client components hold the reader, listening, and Studio panels |
| `prisma/` | `schema.prisma` (SQLite) and the migrations for both database providers |
| `scripts/` | The worker, operator commands, build tooling, evaluations, and the documentation screenshots |
| `e2e/` | The Playwright suite |
| `proxy.ts`, `auth.ts` | Route protection with the per-request CSP nonce, and the Auth.js configuration |

## Requests and authentication

- **Route protection.** `proxy.ts` runs before page requests. Its matcher
  skips `/api/`, `/media/`, `/feed/`, Next's static files and image
  optimizer (`/_next/static`, `/_next/image`), and the install assets
  (`favicon.ico`, `manifest.webmanifest`, `apple-icon.png`, `sw.js`, and the
  `/icon…` files); those routes check access themselves. On every other path
  it sends signed-out visitors to the sign-in page (keeping the path and query
  as `callbackUrl`), except on sign-in, two-step verification, password
  reset, `/setup`, `/offline`, and share links (`/share/`). It also issues the
  nonce for the content security policy on every path it runs on.
- **Browsers** sign in with Auth.js credentials and a JWT session, with
  optional authenticator-app or email two-factor authentication.
- **API clients** send `Authorization: Bearer <token>`. `lib/api-auth.ts`
  looks the token up by its SHA-256 hash.

See [Security](security.md) for the rest.

## Data model

Prisma, with SQLite for development and tests and PostgreSQL in production.
`prisma/schema.prisma` is the single source: the PostgreSQL schema is
generated from it, and `lib/database-provider.ts` covers the few places where
the engines differ, such as search and case-insensitive matching.

| Group | Models |
| --- | --- |
| Accounts | `User`, `Session`, `ApiToken`, `TwoFactorSetup`, `TrustedDevice`, `RecoveryCode`, `PasswordResetToken`, `SignInGrant`, `AuthThrottle` |
| Library | `Entry`, `Tag`, `Annotation`, `EntryImage`, `UserPreference`, `TaggingRule`, `IgnoreOriginRule`, `IgnoreOriginInstanceRule`, `SiteCredential`, `InstanceConfiguration` |
| Intake | `ImportJob`, `ImportJobItem`, `FeedSubscription`, `FeedItem`, `NewsletterInbox` |
| Listening | `ListenQueueItem`, `SpeechPlanCache`, `Briefing` |
| Studio | `Subscription`, `AiUsage`, `Notebook`, `NotebookSource`, `AiThread`, `AiMessage`, `AiArtifact` |
| Metrics | `UsageEvent`, `UsageDay` |

## Saving an article

Every way of saving ends in `lib/entries.ts`: the save form, the bookmarklet,
the share target, the companion, the phone apps, imports, feeds, and
newsletters.

```mermaid
sequenceDiagram
  participant C as Client
  participant W as web (lib/entries.ts)
  participant X as @wallaby/extractor
  participant P as Public page
  participant DB as Database
  C->>W: POST /api/entries {url, tags} (or captured HTML)
  W->>DB: known URL hash? merge tags and state, return it
  W->>X: fetchContent(url)
  X->>P: GET, public address checked on the connection itself
  P-->>X: HTML or PDF
  X-->>W: title, content, language, images (site config, then Readability)
  W->>W: sanitize HTML, guess the language if the page did not say, reading time
  W->>DB: Entry + tags, tagging rules applied
  W-->>C: the entry
```

- **Fetching and extraction** are described in [Extraction](extraction.md).
  A page that answers with an HTTP error is refused rather than saved.
- **Language.** An entry's language comes from the page. When the page gives
  none, `lib/text-language.ts` guesses Chinese or Japanese from the characters.
  The language decides which voice reads the article and which language
  Studio answers in.
- **Images.** With local copies enabled under **Administration**, article
  images are downloaded, re-encoded, held to the instance's quotas, and served
  from `/media/:id`.

## Reading, search, and progress

- **The reader** renders the sanitized HTML on the server. Highlights are
  `Annotation` rows anchored to the text (`lib/annotation-anchors.ts`), so the
  apps can draw them without the DOM.
- **Progress** is stored as a fraction and a listening paragraph, so any device
  can resume.
- **Search** (`lib/search.ts`) uses SQLite FTS5 or a PostgreSQL GIN index, with
  title-weighted ranking and prefix and quoted-phrase matching. The library's
  filters apply before the result limit, so unrelated hits can't hide matching
  entries.
- **Feeds and exports** use the same filters as the library view, so an export
  is exactly the list on screen.

## The worker

`npm run import:worker` runs one process with these loops (`--once` runs each
once, for schedulers):

| Loop | What it does |
| --- | --- |
| `runImportWorker` | Claims import jobs. Claims renew every 30 s, abandoned ones are recovered after 5 min, and retries are bounded |
| `runAiWorker` | Makes queued Studio items: documents, audio overview scripts, illustrations, translations |
| `runFeedWorker` | Checks feeds (hourly, backing off up to a day while one fails) and adds new items to the import queue |
| `runNewsletterWorker` | Reads newsletter mailboxes over IMAP every 15 minutes |
| `runBriefingScheduler` | Every five minutes, makes the daily briefings that are due |
| `runSpeechWarmer` | Makes speech plans for queued articles ahead of listening |
| `pruneExpiredRecords` | Hourly: expired credentials, old import payloads, and usage events older than 90 days (rolled up into daily totals) |

Imports are stored as jobs before processing starts, so a restart loses
nothing. Studio work is also scheduled right after the request with `after()`;
claims are atomic, so the request and the worker never run the same item
twice.
