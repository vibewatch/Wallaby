# Operator commands

Commands for whoever runs an instance. Run them from the repository root, or
inside the container, where the same npm names run compiled JavaScript. They use
the same persistence and extraction code as the app. A user can be named by
username, email address, or ID.

## The worker

```bash
npm run import:worker        # run continuously beside the web app
npm run import:worker:once   # claim at most one job of each kind, for schedulers
```

The worker runs imports, Studio's queued work, feed and newsletter checks, daily
briefings, speech plans for queued articles, and hourly pruning; see
[Server → The worker](../architecture/server.md#the-worker). A deployment that
uses only `import:worker:once` should also schedule `npm run maintenance:prune`.

## Accounts

```bash
read -rsp "Administrator password (16+ characters): " BOOTSTRAP_ADMIN_PASSWORD; echo
export BOOTSTRAP_ADMIN_PASSWORD
npm run users:bootstrap      # create the administrator; never resets an existing one
unset BOOTSTRAP_ADMIN_PASSWORD
```

Set `BOOTSTRAP_ADMIN_USERNAME` to choose a username other than `admin`. Create
other accounts, reset passwords, and grant plans under **Administration**.

## Library

```bash
npm run import:file -- admin ./wallabag.json --importer=wallabag
npm run import:url -- admin https://example.com/story --tags=research,web
npm run export:library -- admin ./library.json
npm run entries:reload -- admin --only-not-parsed --yes
npm run entries:dedupe -- admin
npm run entries:remove-error-pages -- --write
npm run tag:all -- admin
```

- **Importers** match the import page: `auto`, `wallaby`, `wallabag`, `pocket`,
  `instapaper`, `shaarli`, `browser`, `pinboard`, `omnivore`, and `elcurator`.
  - `--mark-as-read` archives everything imported.
  - `--no-fetch` keeps only the content in the file.
  - `--queue-only` leaves the job for a worker.
- **Exports** refuse to overwrite a file unless `--force` is given.
- **`entries:dedupe`** keeps the oldest entry, and merges the status, tags, and
  annotations of the others into it.
- **`entries:remove-error-pages`** lists entries saved from pages that answered
  with an HTTP error (status 400 or above), for one user or everyone. With
  `--write`, it deletes them and their images.
- **`tag:all`** applies the user's automatic tagging rules to every entry.

## Maintenance

```bash
npm run images:cleanup -- --dry-run
npm run maintenance:prune -- --dry-run
```

- `images:cleanup` reconciles stored media with the database. It leaves
  uploaded PDFs alone.
- `maintenance:prune` removes:
  - expired sign-in, two-factor, reset, and API credentials;
  - stale throttle counters;
  - the item payloads of imports that finished more than 30 days ago;
  - usage events older than 90 days, after adding them to the daily totals.

  A continuous worker runs it hourly.

## Local image copies

Turn on local copies of article images under **Administration**, after pointing
`WALLABY_MEDIA_DIR` at a persistent, writable volume. Images are re-encoded,
held to the instance's byte, pixel, and count quotas, and served from
`/media/:id`. EPUB exports include them.

## Database

```bash
npm run db:migrate                                     # apply migrations
DATABASE_PROVIDER=postgresql npm run db:generate       # the PostgreSQL client
```

See [Production operations → Database providers](production.md#database-providers).
