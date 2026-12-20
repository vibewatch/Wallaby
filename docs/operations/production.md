# Production operations

Wallaby's production deployment uses one Next.js web process, one durable import worker, PostgreSQL, persistent local media, and a TLS-terminating reverse proxy. SQLite remains supported for local development and single-instance deployments. Both processes must use the same database and media directory; PostgreSQL support does not by itself provide shared media or justify adding web replicas.

For the EduLoop-style Azure VM and GitHub Actions setup, see [VM deployment](vm-deployment.md), including its off-VM backup requirements.

## Release gate

Run the complete gate from a clean checkout:

```bash
npm ci
npx playwright install --with-deps chromium
DATABASE_URL=file:/tmp/wallaby-release-check.db npm run release
```

The release gate requires a running Docker Engine. It runs lint, TypeScript, unit/integration tests, the 2,037-site extraction corpus, a production build, desktop/mobile Playwright workflows, the production audit, Prisma validation, and container acceptance for both SQLite and PostgreSQL. PostgreSQL acceptance uses an isolated PostgreSQL 16 container and restricted application role, seeds it through the bootstrap and import commands, and tests indexed search and ownership, authentication, HTTP readiness, and worker execution. Both browser-free image profiles must stay below the 700 MB Docker-reported size budget (650 MB plus the on-device voice files Wallaby serves itself) (`docker image inspect .Size`); this is not a registry download-size measurement. The SQLite test checks security headers, non-root execution, administrator bootstrap and shutdown. Test resources are removed after each run. Playwright uses `apps/web/.tmp/e2e-3100`, its own database and test-only encryption keys; none of these tests uses the operator's database. Set `WALLABY_E2E_PORT` to use a different HTTP port, isolated runtime directory, and SMTP sink on the following port. The placeholder URL above satisfies schema validation without a developer `.env`.

The scoped `@prisma/config` override selects `deepmerge-ts` 8 to address GHSA-ggr8-5vv4-36mx without downgrading Prisma or mismatching its CLI and generated client. The application uses plain-record Prisma configuration, not the Map-merging behavior changed by that release. Reassess the override when upgrading Prisma.

## Database providers

`apps/web/prisma/schema.prisma` is the shared domain model and the SQLite development
schema. `apps/web/scripts/database.mjs` derives the PostgreSQL schema from that model;
the two providers have independent, versioned migration histories. Do not apply
SQLite migrations to PostgreSQL or switch a running image's provider.

```bash
DATABASE_PROVIDER=postgresql npm run db:generate
DATABASE_PROVIDER=postgresql DATABASE_URL="$POSTGRES_URL" npm run db:migrate
docker build --build-arg DATABASE_PROVIDER=postgresql -t wallaby-postgresql .
```

For SQLite development, regenerate with `DATABASE_PROVIDER=sqlite npm run
db:generate`. After changing the model, update migrations for **both** providers.
PostgreSQL uses a GIN full-text index with title-weighted ranking, prefix and
phrase matching, `unaccent` normalization, and transactionally updated search
documents; SQLite retains FTS5. Both preserve case-insensitive substring and tag
search. Missing search indexes fall back to scanning, but database errors surface.

With SQLite the web app and the worker are two processes writing one file. Each
switches the database to write-ahead logging (`PRAGMA journal_mode = WAL`, which
stays set in the file) when it starts, so reads carry on while the other process
writes, and adds `socket_timeout=10` to `DATABASE_URL` unless it sets one, so a
query waits up to ten seconds for the other's write lock instead of failing with
"database is locked". It also adds `connection_limit=1` unless the address sets
one: SQLite takes one writer at a time anyway, and with several connections a
query waiting on the file's lock can hold up a transaction in the same process
on a machine with few cores. Back up the `-wal` and `-shm` files with the database.

The default runtime is Alpine, with only Node, npm, the union of Next.js
standalone and compiled operator dependency traces, and required runtime assets.
Yarn, C headers, TypeScript tooling, build caches, SWC build-time binaries, source
maps and type declarations are excluded. Prisma migrations, the continuous
import worker, operator commands, PDF/image native libraries, extraction
definitions and export fonts remain available. npm command names are unchanged;
their image implementations run build-time-compiled JavaScript rather than tsx.

`INSTALL_CHROMIUM=true` automatically selects Debian slim for the entire build,
so native dependencies match the browser-supported glibc runtime. It installs
only Chromium's headless shell, which matches the extractor's current launch
mode. Do not copy Debian-built native modules into the Alpine profile.

Why the image is built this way is in
[Design decisions](../design/decisions.md#a-lean-runtime-image). To prove a particular locally built image without rebuilding it:

```bash
docker build --build-arg DATABASE_PROVIDER=postgresql -t wallaby:proof-postgresql .
WALLABY_TEST_IMAGE=wallaby:proof-postgresql npm run test:postgresql
docker build -t wallaby:proof-sqlite .
WALLABY_TEST_IMAGE=wallaby:proof-sqlite npm run test:container
```

Acceptance preserves explicitly supplied images and removes only its isolated
containers, networks, database volumes and temporary fixtures. It additionally
checks native canvas/sharp, multilingual PDF export/extraction, EPUB and site
configuration assets; PostgreSQL acceptance exercises compiled import/export/
prune operators and authenticated HTTP PDF/EPUB downloads.

## Required configuration

Production startup fails before migrations or traffic when `AUTH_SECRET` is missing, short, or still a placeholder; when `DATABASE_URL` targets `dev.db`; or when encryption, SMTP, feature-flag, or public-origin settings are malformed. Generate independent secrets rather than copying `apps/web/.env.example` values:

```bash
openssl rand -base64 48
openssl rand -base64 32
```

Use the first value for `AUTH_SECRET`. Use separate 32-byte base64 values for `SITE_CREDENTIALS_KEY`, `TWO_FACTOR_KEY`, and `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` when those boundaries are enabled. Keep keys stable across upgrades; losing an encryption key makes the corresponding stored credentials unusable.

Set `AUTH_URL` to the public HTTPS origin; the server refuses to start without it. `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` must be identical for every process serving the same build, and `DEPLOYMENT_VERSION` should be a commit SHA or image digest during rolling deployments.

## TLS and reverse proxy

Expose Wallaby only through an HTTPS reverse proxy. Preserve the original `Host` and set `X-Forwarded-Proto: https`; do not accept client-supplied forwarding headers without replacing them at the proxy. Sign-in throttling limits attempts per client address, which it takes from `X-Forwarded-For`: each proxy appends the address it received the request from, so with `WALLABY_TRUSTED_PROXY_HOPS` proxies in front of Wallaby (default `1`, a single reverse proxy such as the VM deployment's Caddy) the client is that many entries from the right, and anything further left, which the client can forge, is ignored. Set it to `2` behind a CDN or load balancer plus a reverse proxy, or `0` when nothing in front of Wallaby appends the header (the per-address limit is then off; the per-account limit still applies). `X-Real-IP` is not used. The application emits HSTS, a per-request nonce Content Security Policy that runs only its own scripts, clickjacking, MIME-sniffing, referrer, permissions, and no-index headers. Restrict request body size and connection rates at the proxy as an additional outer boundary.

## Storage and backups

Mount `/app/storage` on durable storage for downloaded article media. Back up the
database, media and encryption keys as one consistency unit. Stop web and worker
writers first; use `pg_dump --format=custom` for PostgreSQL and `pg_restore` to
restore into an isolated database. For SQLite, copy the database and its
`-wal`/`-shm` companions along with media:

1. Stop the web and worker containers.
2. Copy the SQLite database, its `-wal`/`-shm` companions if present, and the media directory.
3. Restart both containers and verify `/api/health/ready`.
4. Regularly restore a backup into an isolated environment and run the health probe plus a sign-in/read/export smoke test.

Before upgrades, take a backup. The container entrypoint applies forward migrations before starting either process. Rollback therefore means restoring the previous image and its pre-upgrade database/media backup; code rollback alone is not a database rollback.

## Health and monitoring

- `GET /api/health/live` proves the HTTP process is alive without touching persistence.
- `GET /api/health/ready` proves the configured database is queryable and, when local image capture is enabled, that the media directory is readable and writable.
- Both endpoints are public, return no secrets, and are explicitly non-cacheable.

The Docker image includes a readiness-based health check for either database provider. Ship stdout/stderr to the deployment's log collector and alert on readiness failures, container restarts, `request.failed`, and sustained `auth.credentials_rejected` events. `request.aborted` is informational: the browser stopped reading a page it had requested, usually because the reader navigated on.

### Logs

The web server and the worker write one JSON object per line (errors and warnings to stderr, the rest to stdout):

```json
{"level":"error","event":"feeds.check_failed","service":"wallaby","version":"3f2c1ab","timestamp":"2026-12-15T08:00:00.000Z","subscriptionId":"cm…","error":{"name":"TypeError","code":"ECONNRESET","message":"fetch https://feeds.example.com/rss failed","stack":["at …","at …"]}}
```

- Every line has `level` (`debug`, `info`, `warn`, or `error`), `event` (a stable name such as `request.failed`, `ai.artifact.failed`, or `maintenance.pruned`), `service`, `version` (`DEPLOYMENT_VERSION`, else the app's package version), and `timestamp`.
- Other fields are internal ids and counts. Titles, addresses, article text, email addresses, tokens, request headers, and request bodies are never logged.
- A failure adds `error`: its name, a code when it has one, its message with URL query strings and fragments, email addresses, and credentials removed (at most 300 characters), and its first five stack frames.
- `LOG_LEVEL` sets the lowest level written: `debug`, `info` (the default), `warn`, or `error`. `debug` adds a `speech.plan` line with the timing of each speech plan. The first-run setup code is printed whatever the level.
- Lines written while serving an API request carry its `requestId`. A client may send `X-Request-Id` (8 to 64 letters, digits, or hyphens) with each request; otherwise the server makes one. Either way the response echoes it in `X-Request-Id`, and API error bodies include it as `error.requestId`, so a reader's report of a failure can be matched with the server's lines. Clients should send a new one with each request.
- The worker logs `maintenance.storage` hourly, after pruning, with the bytes and files in each top-level folder of the storage volume (`media`, `speech-models`, and `.` for the database files at the top).
- Imports: `imports.job_started` (with `total` and `attempt`), `imports.job_finished` (with `total`, `imported`, `skipped`, and `failed`), `imports.job_requeued` when shutdown hands a job back, and `imports.job_failed` (`warn` with `final: false` while the job will be tried again, `error` with `final: true` when it has failed for good).
- Feeds: `feeds.checked` at `info` for each pass that checked any feed, with `checked` and `failing` counts.
- AI provider calls: `ai.call` at `debug` with `feature`, `provider`, `durationMs`, and token counts; `ai.call_timed_out` and `ai.call_failed` at `warn` with `durationMs` and a `reason`; `ai.provider_unavailable` at `warn` when the worker puts a Studio item back in the queue because its provider is down.
- The worker: `worker.started`, `worker.stopping`, `worker.stopped`; `worker.loop_failed` when a pass of one of its loops fails (it backs off and carries on); `worker.loop_stalled` and `worker.loop_recovered` (see Worker below); `worker.loop_exited` and `worker.crashed` before it exits with a failing code.

- Lines inside a trace carry `traceId` and `spanId` (see Tracing below). When traces aren't recorded but the caller sent a W3C `traceparent` header (a tracing proxy or load balancer), API lines carry the caller's `traceId`, so they can still be found from its trace.
- API requests are logged as `request.completed` at `debug` with `method`, `route` (the pattern, such as `/api/entries/[id]`), `status`, and `durationMs`; a request that takes 2.5 seconds or more is logged as `request.slow` at `warn`.

### Metrics

Set `WALLABY_METRICS_TOKEN` to a random string of at least 32 characters (the server refuses a shorter one) to serve Prometheus metrics at `GET /api/metrics`, read with `Authorization: Bearer <token>`. Without the token the endpoint answers 404. The worker serves the same format on `http://<worker>:<WALLABY_WORKER_METRICS_PORT>/metrics` when that port is set, with the same token; don't publish that port outside the host's private network. The default Compose file passes `WALLABY_METRICS_TOKEN` and `WALLABY_WORKER_METRICS_PORT` through (the VM deployment passes whatever its `app.env` sets), and neither publishes the worker's port: scrape it from the Compose network (for example `wallaby-worker:9464`). Unset, the worker opens no port.

| Metric | Type | Labels | Meaning |
|---|---|---|---|
| `wallaby_http_requests_total` | counter | `method`, `route`, `status` | API requests answered |
| `wallaby_http_request_duration_seconds` | histogram | `method`, `route` | Time to answer API requests |
| `wallaby_jobs_total` | counter | `kind`, `outcome` | Background jobs finished (worker): `outcome` is `succeeded`, `failed`, or `retried` (handed back to be tried again) |
| `wallaby_job_duration_seconds` | histogram | `kind` | Time background jobs took (worker) |
| `wallaby_ai_calls_total` | counter | `feature`, `outcome` | Calls to the AI provider: `outcome` is `ok`, `refused`, `failed`, or `timeout` |
| `wallaby_ai_tokens_total` | counter | `feature`, `direction` | Tokens the AI provider reported |
| `wallaby_page_fetches_total` | counter | `outcome` | Article pages fetched to save or refetch: `ok`, `kept_unfetched` (the link was saved without its article), or `failed` |
| `wallaby_auth_failures_total` | counter | `kind` | Rejected sign-ins, codes and API tokens |
| `wallaby_browser_proxy_refusals_total` | counter | | Connections headless Chromium tried to make to non-public addresses, refused (each logged as `extractor.browser_refused` with the host); a rise means pages reaching for internal hosts |
| `wallaby_queue_items` | gauge | `queue`, `status` | Imports and Studio items waiting or running |
| `wallaby_queue_oldest_seconds` | gauge | `queue` | Age of the oldest waiting item; growing means the worker is stuck |
| `wallaby_queue_failed_last_hour` | gauge | `queue` | Items that failed in the last hour |
| `wallaby_worker_heartbeat_age_seconds` | gauge | `host` | Seconds since each worker's heartbeat (written every 30 s) |
| `wallaby_ai_calls_in_flight` | gauge | | AI calls holding credits |
| `wallaby_feeds_failing` | gauge | | Feed subscriptions whose last check failed |
| `wallaby_process` | gauge | `role`, `measure` | Resident memory, heap used, uptime, event loop delay (p99) of the web or worker process |
| `wallaby_build_info` | gauge | `role`, `version` | 1, labelled with the running version |
| `wallaby_metrics_collector_failed` | gauge | `collector` | 1 when a scrape couldn't read the database gauges |

Job kinds: `import_batch` (one claim of an import: up to 50 items), `import` (a whole import, from its first claim until it completed or failed), `ai_artifact` (a Studio item), `speech_plan`, `feed_check` and `newsletter_check` (a pass over what was due), `briefing` (a pass of the briefing scheduler), `maintenance` and `unfetched_retry` (hourly). AI `feature`s: `ask`, `library`, `summary`, `studio`, `audio_overview`, `illustration`, `illustration_image`, `translation`.

Counters start again from zero when a process restarts. Suggested alerts: `wallaby_worker_heartbeat_age_seconds > 120`, a rising share of `outcome=~"failed|timeout"` in `wallaby_ai_calls_total`, `wallaby_queue_oldest_seconds{queue="imports"} > 1800`, a rising share of `status=~"5.."` in `wallaby_http_requests_total`, `wallaby_metrics_collector_failed == 1`, and the p95 of `wallaby_http_request_duration_seconds` above a second or two.

Product usage (what readers listen to and which features they use) is a separate thing, kept in the database for administrators: see [Product metrics](metrics.md).

### Tracing

Set `OTEL_EXPORTER_OTLP_ENDPOINT` (for example `http://otel-collector:4318`) to send traces over OTLP/HTTP to an OpenTelemetry collector; the standard `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` and `OTEL_TRACES_SAMPLER_ARG` (the share of new traces kept, 0 to 1, default 1) apply. Without an endpoint nothing is recorded. The web app records a span for each request, continuing the caller's `traceparent`, with Next.js's own spans inside it; the worker (`wallaby-worker`) records one per job. Spans carry ids and counts only, like the log.

## Worker and external boundaries

Run the import worker continuously. The default Compose profile starts it only after the web container is healthy. Every 30 seconds the worker writes its heartbeat to the database (shown on the **Administration** page) and then touches `worker-heartbeat` in the storage folder; both Compose files mark the worker unhealthy when that file is more than two minutes old, so a worker that hangs or loses its database shows up in `docker compose ps`. The worker runs several loops (imports, Studio items, feeds, newsletters, briefings, speech plans); each records when it last finished a pass, and long jobs mark their loop alive when they renew their claim. While any loop has shown no progress for ten minutes the worker logs `worker.loop_stalled` and stops beating, so the container turns unhealthy. A pass that fails (a database error, say) is logged as `worker.loop_failed` and retried after a pause that doubles up to five minutes; a loop that ends on its own makes the worker log `worker.loop_exited`, stop the others, and exit with code 1, so `restart: unless-stopped` starts it again. Both Compose files rotate each container's log (`json-file`, three files of 10 MB). The **Background work** card on the Administration page shows queued, running, and failed counts for imports, Studio items, feeds, newsletters, and briefings, the oldest queued item's age, the last heartbeat, and the latest failures with their stored errors. Jobs and their initial items are published atomically, active claims renew every 30 seconds, and abandoned claims are recovered after five minutes. Unique claim tokens prevent stale workers from publishing results after recovery, and retries are bounded. For the SQLite profile, keep one worker process; its internal concurrency already processes three items at once.

A claim processes at most 50 of an import's items; the job then goes behind the jobs already waiting, without using one of its five attempts, so a large library import takes turns with the small imports feed checks queue. On shutdown (`SIGTERM`) the worker stops taking items, lets the ones in flight finish, and hands the job back the same way. **Run now** on the import page doesn't run the import in the web request: it puts the job first in the worker's queue and clears its items' retry waits.

Recovered imports finish image processing and automatic tagging before completing. Image downloads stay outside database transactions; only a current claim can publish their results. Abrupt process death can leave unreferenced media files, which the existing `images:cleanup` command reconciles.

Studio items (documents, audio overviews, illustrations, translations) are claimed atomically. On shutdown the worker stops the running model call and puts the item back in the queue without using up an attempt. An item still running 20 minutes after its claim is queued again, up to three claims; after that it fails as interrupted, so the reader can ask again, and a daily briefing waiting on it fails too.

When the AI provider is down or overloaded (a timeout, no connection, a rate limit, or a 5xx answer), the worker puts the item back in the queue rather than failing it, and pauses Studio work: 15 seconds after the first such failure, doubling with each one in a row up to five minutes, until a call succeeds (`ai.provider_unavailable`). This uses none of the item's attempts, except for a timeout, which may be the request's own fault; an item still waiting a day after it was asked for fails as usual. Items a reader is waiting for in the web app fail at once, as before. Each provider request has its own time limit (two minutes for an answer, three for a document, six for an audio overview's script); the SDKs retry a failed request twice, or once for the six-minute kind, so that a single request gives up well within the 20-minute claim.

The continuous worker also prunes expired credentials and old import payloads hourly, logging `maintenance.pruned` with per-table counts (or `maintenance.prune_failed`). It also removes, after 30 days, finished imports queued by feed checks (`feedImports`; the reader's own imports stay in the history), failed Studio items no briefing or listening queue refers to (`failedArtifacts`), and speech plans no one has read (`speechPlans`; they are made again when asked for); and, after 90 days, the record of feed items seen beyond each feed's newest 500 (`feedItems`). Deployments that only run `import:worker:once` from a scheduler should schedule `npm run maintenance:prune` too.

The continuous worker also checks feed subscriptions (four at a time, in passes of 20, going straight on to the next pass while a full one was due, otherwise once a minute; each feed hourly, backing off up to a day while a feed fails, logging `feeds.check_failed` only for unexpected errors) and newsletter mailboxes (every 15 minutes over IMAP, backing off up to six hours). New feed items become ordinary import jobs. A mailbox password is encrypted with `SITE_CREDENTIALS_KEY`, so newsletters need that key; it is never logged, and the IMAP client's protocol log is off. Mail servers must have public addresses, like every other outbound connection; set `WALLABY_IMAP_ALLOW_PRIVATE_HOSTS=true` to let readers connect to a mail server on a private network. Newsletters are pulled over IMAP only: receiving them through an inbound-mail webhook (Mailgun, Postmark, Cloudflare Email Workers) with per-reader addresses is planned for later.

Uploaded PDFs are limited to 50 MB and 500 pages; change that with `WALLABY_PDF_MAX_BYTES` (bytes) and `WALLABY_PDF_MAX_PAGES`. The original file is stored in the media directory beside the entry's images, so include it in backups; `images:cleanup` leaves it alone. Uploads are read into memory; reading stops, with `413 pdf_too_large`, as soon as a body passes the limit, whether or not it declares a `Content-Length`. Keep the reverse proxy's body limit at or above the PDF limit: the VM deployment's Caddy allows 55 MB.

A bulk **Fetch again** from the library runs in the web process after the response and logs `entries.refetch.completed` with `fetched`, `incomplete`, and `failed` counts. A restart abandons the rest of a batch harmlessly; for whole-library reloads, prefer `npm run entries:reload`.

With instance email configured (the vibewatch/sendmail send API via `SENDMAIL_URL` and `SENDMAIL_TOKEN`, or SMTP) and `AUTH_URL` set, the sign-in page offers **Forgot your password?**. Reset emails are sent after the response so its timing does not reveal whether an account exists; a delivery failure is logged as `password_reset.delivery_failed` and the user sees the same confirmation, so alert on that event. Without instance email, administrators reset passwords on the **Administration** page (`/entries/admin`).

SMTP delivery, authenticated publication login, and optional Chromium extraction depend on real external providers and must be smoke-tested with deployment-owned accounts. Browser extraction also requires `INSTALL_CHROMIUM=true` at image build time together with `WALLABY_BROWSER_RENDER=true` at runtime; ordinary HTTP extraction remains available when both are off.

## Operational checks

After every deployment:

1. Confirm `/api/health/live` and `/api/health/ready` return 200.
2. Sign in, save a known public article, open its reader, and remove the temporary entry.
3. Queue a one-entry import and confirm the worker completes it.
4. Export the library and verify the download opens.
5. Check structured logs for configuration warnings, request failures, or restart loops.
