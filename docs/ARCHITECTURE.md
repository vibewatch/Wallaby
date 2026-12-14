# Architecture

Wallaby is one self-hosted server and three kinds of client. The server owns
every account, every saved article, and every AI call. The clients are a browser
UI that the server renders, a browser companion, and native Android and iOS apps.
This page shows how the pieces fit and how data moves between them. The reasons
behind the main choices are in [Design decisions](DESIGN.md), and what each
screen does is in the [User guide](USER_GUIDE.md).

```mermaid
flowchart LR
  subgraph Devices
    B[Browser<br/>Next.js UI, on-device voice]
    X[Browser companion<br/>Chrome, Firefox]
    A[Android app<br/>Compose + shared core]
    I[iOS app<br/>SwiftUI + shared core]
  end
  subgraph Instance["Your Wallaby instance"]
    W[web<br/>Next.js server]
    K[worker<br/>import:worker]
    D[(PostgreSQL<br/>SQLite in development)]
    S[/storage volume<br/>media, speech models/]
  end
  P[Public web pages,<br/>feeds, IMAP mailbox]
  L[AI provider<br/>Azure OpenAI, Anthropic,<br/>OpenAI-compatible]
  ST[Stripe]

  B -- session cookie --> W
  X -- API token --> W
  A -- API token --> W
  I -- API token --> W
  W --- D
  K --- D
  W --- S
  K --- S
  W -- SSRF-checked fetch --> P
  K -- SSRF-checked fetch --> P
  W -- Studio requests --> L
  K -- queued Studio work --> L
  W -- checkout, webhooks --> ST
```

## Repository

An npm workspaces monorepo. Run every command from the root; workspace
scripts are forwarded to the right package.

| Path | What it is |
| --- | --- |
| `apps/web/` | The Next.js server (`@wallaby/web`): pages, server actions, the JSON API, the worker, and operator scripts |
| `apps/web/app/` | App Router routes: the library (`entries/`), the reader (`entries/[id]`), Studio, settings, administration, `api/`, feeds, exports, sharing |
| `apps/web/lib/` | Domain modules, one concern per file (see below) |
| `apps/web/components/` | React components; client components hold the reader, listening, and Studio panels |
| `apps/web/prisma/` | `schema.prisma` (SQLite) and the generated PostgreSQL schema and migrations |
| `apps/web/scripts/` | Operator commands, the worker, build tooling, the [prompt evaluation](AI_STUDIO.md#testing), and the [docs screenshots](#documentation-screenshots) |
| `apps/web/e2e/` | The Playwright suite, accessibility checks included |
| `apps/extension/` | The Chrome and Firefox companion (`@wallaby/extension`) |
| `apps/mobile/shared/` | Kotlin Multiplatform core used by both phone apps |
| `apps/mobile/android/` | The Android app: Jetpack Compose, Media3 |
| `apps/mobile/ios/` | The iOS app: SwiftUI, generated with XcodeGen |
| `packages/extractor/` | The extraction engine, usable on its own ([map](EXTRACTOR.md)) |
| `packages/extractor-site-config/` | The CC0 per-site extraction rules |
| `packages/shared/` | Code shared by the server and the companion, such as URL normalization |
| `deploy/` | The VM deployment script and Compose file ([VM deployment](VM_DEPLOYMENT.md)) |

## The server

The server is a single Next.js 16 application. Pages render on the server and
change data through server actions. Every other client uses the
[JSON API](API.md) under `app/api/`. Both paths call the same `lib/` functions,
so a rule such as "saving a known URL merges its tags" lives in only one place.

```mermaid
flowchart TB
  subgraph Entry points
    P[Pages and server actions<br/>app/entries/**, app/studio/**]
    R[JSON API<br/>app/api/**]
    C[CLI scripts<br/>scripts/*.ts]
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

**Requests and authentication.**
- `proxy.ts` runs before every request. It sends signed-out visitors to the
  sign-in page, except on public paths: the API, feeds, share links, media and
  setup. It also issues a per-request nonce for the
  content security policy.
- Browsers sign in with Auth.js credentials and a JWT session, with optional
  authenticator-app or email two-factor authentication.
- API clients send `Authorization: Bearer wb_…`. `lib/api-auth.ts` looks the
  token up by its SHA-256 hash, so the token itself is never stored.
- Sign-in, two-factor and reset attempts are throttled in the database
  (`AuthThrottle`).

**Database.**
- Prisma with SQLite for development and tests, and PostgreSQL in production.
- `prisma/schema.prisma` is the single source.
- The PostgreSQL schema is generated from it, and
  `lib/database-provider.ts` covers the few places where the two engines differ,
  such as search and case-insensitive matching.
- The main groups of models:

| Group | Models |
| --- | --- |
| Accounts | `User`, `Session`, `ApiToken`, `TwoFactorSetup`, `TrustedDevice`, `RecoveryCode`, `PasswordResetToken`, `SignInGrant`, `AuthThrottle` |
| Library | `Entry`, `Tag`, `Annotation`, `EntryImage`, `UserPreference`, `TaggingRule`, `IgnoreOriginRule`, `SiteCredential` |
| Intake | `ImportJob`, `ImportJobItem`, `FeedSubscription`, `FeedItem`, `NewsletterInbox` |
| Listening | `ListenQueueItem`, `SpeechPlanCache`, `Briefing` |
| Studio | `Subscription`, `AiUsage`, `Notebook`, `NotebookSource`, `AiThread`, `AiMessage`, `AiArtifact` |
| Metrics | `UsageEvent`, `UsageDay` |

## Saving an article

All the ways of saving end in `lib/entries.ts`: the save form, the
bookmarklet, the share target, the companion, the phone apps, imports and feeds.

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
  W->>W: sanitize HTML, guess language if the page did not say, reading time
  W->>DB: Entry + tags, tagging rules applied
  W-->>C: the entry
```

- **Fetching.** Every outbound fetch, feed checks included, may only reach
  public addresses. The address is checked again on the connection itself, so a
  DNS answer that changes between lookups can't reach internal services.
- **Error pages.** A page that answers with an HTTP error is refused rather
  than saved. A page that is gone or refuses the server is read from the
  Internet Archive's latest capture, and the reader says so.
- **Companion captures.** The companion can send a page's HTML, captured in the
  browser with Readability. That content is sanitized the same way.
- **Language.** An entry's language comes from the page. When the page doesn't
  give one, `lib/text-language.ts` guesses Chinese or Japanese from the
  characters. The language decides which voice reads the article and which
  language Studio answers in.
- **Imports.** Imports and feed items are stored as jobs first. The worker
  processes them with renewable claims and a limited number of retries.

## Reading, search, and progress

- **The reader** renders the sanitized HTML on the server. Highlights are
  `Annotation` rows anchored to the text (`lib/annotation-anchors.ts`).
  Reading progress is saved as a fraction, and any device can resume from it.
- **Search** ranks matches in title, content, tags and domain, using prefix and
  quoted-phrase matching (`lib/search.ts`). It filters with the library's filters
  before applying the result limit, so unrelated hits can't hide matching entries.
- **Feeds and exports** use the same filters as the library view, so an export
  is exactly the list on screen.

## Listening

Every client speaks with the same models: Paradee-8M for English and
Kokoro-82M v1.1-zh for Chinese, both run with ONNX Runtime on the reader's own
device. The server never makes article audio. What differs between clients is
who turns text into the model's input tokens.

```mermaid
flowchart LR
  subgraph Server
    SP[lib/listening/speech-plans.ts<br/>eSpeak-NG for English, jieba for Chinese]
    SC[(SpeechPlanCache<br/>gzipped, per entry, voice, model)]
    SM[/api/speech-models<br/>Kokoro files, SHA-256 checked/]
  end
  subgraph Browser
    BE[English: phonemize in a Web Worker<br/>Paradee via onnxruntime-web]
    BZ[Chinese: plan from server<br/>Kokoro float32 in a worker]
  end
  subgraph Phones
    PS[Plan from server<br/>Paradee bundled, Kokoro int8 downloaded]
  end
  SP --- SC
  SP -- "GET /api/entries/:id/speech (ETag)" --> BZ & PS
  SM --> BZ & PS
```

- **Speech plans.** A plan lists, for each paragraph, the model's input tokens
  and which tokens each word covers. The device runs the model and times each
  word from the durations the model returns. That is how the spoken word is
  highlighted.
- **Caching.** Plans are cached against the SHA-256 of the article's
  paragraphs. Requests carry an `ETag`, so a phone that already holds a plan
  gets `304 Not Modified`.
- **Plans made ahead.** The worker plans articles in listen queues
  (`lib/listening/warm.ts`) before anyone presses Play.
- **The Chinese model.** The server fetches it from a pinned revision, checks
  its SHA-256, and serves it. Devices check the same hash before they keep it.
- **Queue and progress.** The listen queue and the listening position are
  stored on the server (`ListenQueueItem` and the entry's progress), so
  listening started on one device continues on another.

## The phone apps

The two apps share their non-UI code as a Kotlin Multiplatform core. Each draws
its own native interface on top.

```mermaid
flowchart TB
  subgraph shared["apps/mobile/shared (Kotlin Multiplatform)"]
    API[api/<br/>WallabyApi, models]
    LIB[library/ + offline/<br/>Library, OfflineStore, pending changes]
    RD[reader/<br/>ReaderDocument, ArticleText]
    LST[listen/<br/>ListenSession, queue, overviews]
    SPK[speech/<br/>Paradee, Kokoro, SpeechPlan, timing]
    STU[studio/]
  end
  subgraph android["android (Compose)"]
    AUI[ui/] --> PB[playback/<br/>Media3 PlaybackService]
    KS[data/<br/>Keystore sealer, connection]
    WM[work/<br/>WorkManager background sync]
  end
  subgraph ios["ios (SwiftUI)"]
    IUI[Screens/] --> IA[App/<br/>Now Playing, background refresh,<br/>NetworkCost]
    IE[Speech/<br/>ONNX Runtime C API, AVAudioEngine]
    SH[Share extension<br/>URLSession only]
  end
  AUI & IUI --> LIB & RD & LST & STU
  LST --> SPK
  LIB --> API
```

**Offline.**
- `OfflineStore` keeps entries, reader content, speech plans and the queue on
  disk, together with a log of changes made while offline.
- Starring, archiving, progress and queue edits apply locally first. They are
  replayed in order once the instance can be reached again.
- Stored data is sealed: Android encrypts it with a key held in the Keystore.
  On iOS, the files use Data Protection.
- Background work (WorkManager on Android, background app refresh on iOS)
  keeps the queue, unread and starred articles offline, each with its speech
  plan.
- Voice downloads wait for an unmetered network.

**Connection.**
- The instance address and an API token are stored encrypted: in the Keystore on
  Android, and in the Keychain on iOS.
- A `wallaby://connect` link from the QR code in **Settings → API access** fills
  in both, after the user confirms.
- Requests do not follow redirects, so the token is sent only to the address
  the user connected.

## Wallaby Studio (AI)

[Wallaby Studio](AI_STUDIO.md) covers the AI features in detail. Structurally:

- **The provider.** `lib/ai/llm.ts` picks one text provider from the
  environment: Anthropic, Azure OpenAI or any OpenAI-compatible endpoint. Azure
  can sign in with Entra ID, so no API key is needed; this deployment uses a
  service principal with `gpt-6-luna`.
- **Sources and citations.** Every prompt is built from the reader's own saved
  text (`lib/ai/sources.ts`), which is cut into numbered paragraphs so that
  answers can cite `[n]` back to them.
- **Ask my library** first retrieves the most relevant paragraphs across the
  library, then answers from them. Retrieval uses the full-text index to find
  candidate articles and BM25 to rank their paragraphs (`lib/ai/library.ts`),
  with no embeddings and no provider calls.
- **Fast and slow work.** Summaries, answers and translations are made during
  the request. Longer work is stored as `AiArtifact` rows and the worker makes
  it: briefing docs, study guides, audio overview scripts, illustrations and
  daily briefings.
- **Credits.** Each call is charged to `AiUsage`. `lib/billing/entitlements.ts`
  checks the plan and the credits left before any call, and a call that fails is
  not charged.
- **Audio overviews** are scripts. Clients speak them with the on-device voice
  and a plan from `/api/ai/artifacts/:id/speech`, just like articles.

## The worker

`npm run import:worker` runs one process with these loops:

| Loop | What it does |
| --- | --- |
| `runImportWorker` | Claims import jobs (claims renew every 30 s; abandoned claims are recovered after 5 min) |
| `runAiWorker` | Makes queued Studio items |
| `runFeedWorker` | Checks subscribed feeds and adds new items to the import queue |
| `runNewsletterWorker` | Reads the newsletter IMAP mailbox |
| `runBriefingScheduler` | Every five minutes, makes the daily briefings that are due |
| `runSpeechWarmer` | Makes speech plans for queued articles |
| `pruneExpiredRecords` | Hourly: expired credentials, old import payloads, and usage events (rolled up into daily totals) |

`--once` runs each loop once, for schedulers.

## Browser companion

A Manifest V3 extension for Chrome and Firefox (`apps/extension/`):

- **Saving.** The popup and the context menu save the current page or a link.
  Saving runs in the background script and uses an API token.
- **Pages the server can't fetch.** For these, the companion captures the
  readable part of the page in the tab (`capture.ts`, Readability) and sends
  the HTML instead.
- **Permissions.** Host permission is asked only for the connected instance.

## Deployment and CI

```mermaid
flowchart LR
  G[push to main] --> RG[release.yml<br/>verify, e2e, extensions,<br/>Android, iOS, image, PostgreSQL]
  RG -- success --> DV[deploy-vm.yml<br/>Azure login, Run Command]
  DV --> VM[Webstack VM<br/>docker compose: web + worker]
  VM --- PG[(shared PostgreSQL)]
  VM --- CD[Caddy, TLS]
  T[tag android-v*] --> AR[android-release.yml<br/>signed APK and AAB]
```

**Release gate** (`.github/workflows/release.yml`): runs `npm run verify`, the
Playwright suite, the extension builds, and the Android build and tests. It also
runs the iOS build, unit tests and UI tests, including tests against a live
seeded server on a macOS runner. Finally it builds the container image and checks
it against PostgreSQL.

**Deploy** (`.github/workflows/deploy-vm.yml`) runs only after the gate passes:
- It builds an immutable image and pushes it.
- It uses Azure Run Command to start the `web` and `worker` services from
  `deploy/docker-compose.vm.yml` on the VM.
- Application settings come from the GitHub `production` environment. Its
  `WALLABY_AI_*` variables and secret set up the AI provider.
- Details are in [VM deployment](VM_DEPLOYMENT.md) and
  [Production operations](PRODUCTION.md).

## Testing

| Layer | Where | Run |
| --- | --- | --- |
| Unit and integration | `apps/web/**/*.test.ts` (Vitest, SQLite; IMAP against an in-process server) | `npm run verify` |
| Browser | `apps/web/e2e/` (Playwright, axe accessibility checks) | `npm run test:e2e` |
| Extraction corpus | `packages/extractor/tests`, site-config reconciliation | `npm run test:site-configs` |
| Shared mobile core | `apps/mobile/shared/src/commonTest` (runs the real voice model on the JVM) | `./gradlew :shared:jvmTest` |
| Android | instrumented tests, lint | `./gradlew :android:connectedDebugAndroidTest :android:lintDebug` |
| iOS | unit, system, UI, and live-server tests | `xcodebuild test -scheme Wallaby …` (CI only on Linux hosts) |
| AI prompts | billed evaluation on purpose-written articles | `npx tsx scripts/prompt-evaluation/evaluate.ts` |

## Documentation screenshots

The images under `docs/images/` come from a throwaway instance filled with
original articles (`apps/web/scripts/docs/`). Never point these scripts at a real
instance.

1. Start a production build on a local SQLite database, with a worker. Set an
   AI provider if the Studio images should be refreshed.
2. Run `scripts/docs/seed.ts reader`, then `scripts/docs/seed.ts content`. This
   makes a summary, an answer, a translation and an audio overview, which costs a
   few cents.
3. Run `scripts/docs/screenshots.ts [name …]` to take the web shots.
4. Run `npm run extension:build`, then `scripts/docs/extension-screenshots.ts`
   to take the companion shots.
5. Run the `ios-screenshots` workflow (`gh workflow run ios-screenshots.yml`).
   It seeds the same instance on a macOS runner, drives an iPhone simulator
   with the `DocsScreenshots` UI test, and uploads the PNGs as an artifact.
6. Take the Android shots on an emulator connected through the
   `wallaby://connect` link, with demo mode on for a clean status bar.
7. Quantize the images, for example with ImageMagick:
   `convert in.png -strip -colors 256 PNG8:out.png`.
