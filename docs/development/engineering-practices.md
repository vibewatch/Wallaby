# Engineering practices

What building Wallaby taught us, written down so the next change starts from it. Each practice says
what went wrong or would go wrong without it, what we do instead, and where it lives. How each part
of the system works is on its own page ([Mobile apps](../architecture/mobile.md),
[Server](../architecture/server.md), [Security](../architecture/security.md),
[Listening](../architecture/listening.md), [Releases](releases.md)); this page is about the habits
behind them.

Paths are relative to the repository root. `shared/` is
`apps/mobile/shared/src/commonMain/kotlin/com/vibewatch/wallaby/core/`, `android/` is
`apps/mobile/android/src/main/java/com/vibewatch/wallaby/`, and `ios/` is `apps/mobile/ios/Wallaby/`.

## The habits under everything

1. **Do work in proportion to what changed.** Redraw what a change touches, send what is new,
   synthesize what will be heard. Most of the battery and rendering work below is this one idea
   applied to a different resource.
2. **Do the expensive thing once.** Unwrap a key once per process, make a thumbnail once, fetch a
   voice plan once, look up a host once and connect to the address that was checked.
3. **Put a bound on everything.** Request bodies, batches, concurrency, caches, retries, timeouts,
   exports. Every unbounded thing in this codebase eventually became a bug or an attack.
4. **Tell a refusal from a failure.** A refusal ("this highlight no longer exists") is final; a
   failure (a timeout, a proxy's login page, a provider outage) is retried. Mixing them up either
   loses the reader's work or retries forever.
5. **Never lose what the reader did.** An offline change survives a crash, a rejected token, a
   switch of instance, and a damaged file.
6. **Every fixed bug gets a test named after it.** Test names read as the behavior they protect
   (`keepsChangesMadeWhileASyncIsSending`), so a failure explains itself.
7. **No compatibility code while in testing.** When a format changes, the old one goes
   ([Design decisions](../design/decisions.md#no-compatibility-while-in-testing)).

## Battery and rendering on the phones

### Redraw only what a change touches

Listening moves a word highlight several times a second. Anything that observes it redraws at that
rate, so the rule is that only the views showing the word may observe it.

- **The word has its own stream.** `Narrator` publishes the session by paragraph and sentence, and
  the word separately (`Narrator.words`; on iOS `Spoken.word` in `ios/App/AppModel.swift`). Only the
  paragraph being read and `SpokenText` watch it (`shared/speech/Narrator.kt`,
  `android/ui/ListenPanel.kt`, `android/ui/ArticleTextView.kt`).
- **Draw behind the text instead of restyling it.** The word's box is painted behind text that is
  already laid out, so a word change costs a redraw, not a layout.
- **Controls change per paragraph, not per sentence.** `ListenState.withoutSentence()` strips what
  the play controls don't show.
- **Screens take only the fields they display.** `ReaderScreen`, `QueueScreen` and `MainActivity`
  receive slices of the session. On iOS a reader showing another article ignores the playing
  article's sentences (`AppModel.listeningEntry`), and the mini player sits outside the navigation
  stack (`BottomBars` in `ios/Screens/MainView.swift`).
- **Tell Compose which types are stable.** Compose treats types from another module, and Kotlin
  collections, as unstable, so an equal new value recomposes the screen.
  `apps/mobile/android/compose-stability.conf` declares the shared core's types and `List`, `Set`,
  `Map` and `IntRange` stable.
- **Report continuous values in steps.** Scroll changes every frame; Android derives only the
  crossings it acts on, and iOS reports in 0.5% steps (`ios/Screens/ArticleWebView.swift`). The
  widget moves in twentieths, and the lock screen, media session and Live Activity update only when
  what they show changes.
- **Animate alpha only.** Image fades and the loading shimmer change the layer's alpha, so nothing
  is composed again per frame (`android/ui/RemoteImage.kt`, `android/ui/Components.kt`).
- **Cap streamed text at ten updates a second.** Laying out an AI answer again for every chunk is
  wasted work (`StreamedPieces` in `ios/Screens/StudioSheet.swift`).
- **Memoize SwiftUI layout.** The iOS reader keeps the last layout for equal inputs
  (`Inputs: Equatable` in `ios/Screens/TextReader.swift`).

### Keep the audio hardware and CPU quiet

- **Let idle inference threads sleep.** ONNX Runtime's worker threads spin between calls by
  default. `session.intra_op.allow_spinning=0` turns that off (`ParadeeModel.kt`, `KokoroModel.kt`,
  `ios/Speech/ParadeeEngine.c`).
- **Use few threads.** English synthesis uses two threads, which keeps it off the big cores; the
  heavier Chinese model uses up to four.
- **Poll playback position only when someone is looking.** The player checks every 50 ms while the
  words are on screen, every 500 ms (Android) or 1 s (iOS) otherwise, and not at all while paused
  (`Narrator.setFollowing`, driven by whether a screen shows the words). Android also uses
  `PERFORMANCE_MODE_POWER_SAVING` with a 4-second buffer.
- **One audio track per session.** Creating an `AudioTrack` per paragraph was replaced by one track
  that plays paragraph after paragraph, starting once 0.1 s is buffered (`AudioTrackPlayer`).
- **Rest the audio 30 seconds after it stops.** Releasing it at once broke the next queued article,
  because iOS can refuse to start audio again from the background; never releasing it kept the
  hardware awake. `Narrator.restSoon` releases after 30 s, and an explicit stop releases at once.
- **Don't synthesize what was skipped.** Skipped paragraphs are dropped from the work queue, and
  synthesis stops between model calls (`NarratorTest.makesEachParagraphOnceAndNotThoseSkippedPast`).
- **Bypass the time-pitch unit at normal speed** on iOS (`AudioEnginePlayer.applySpeed`).

### Wake the radio rarely, and for a lot at once

- **Report progress at most once a minute.** Every report wakes the radio. Listening reports every
  60 s (`ListenSession.REPORT_EVERY_MS`); reading saves at most every 30 s, and only after the reader
  moved.
- **Batch offline copies and send only what changed.** One request carries up to 20 articles' text,
  paragraphs and highlights. The phone sends the `contentVersion` it holds, and the server leaves out
  text that hasn't changed (`WallabyApi.offlineCopies`, `Library.BATCH`). A voice plan past its first
  page comes in one request, revalidated by ETag.
- **Stop asking once the answer is settled.** Briefing checks stop once today's briefing is settled
  and handled (`BriefingNotice.nothingToAsk`).
- **Heavy work waits for a charger and Wi-Fi.** Android prefetches on unmetered networks while
  charging and skips briefing checks on low battery. iOS uses a `BGProcessingTask` that requires
  power and a network and skips Low Power Mode.
- **Reuse connections.** Image responses are drained rather than disconnected, so the connection
  goes back to the pool and the next image skips a TLS handshake (`RemoteImage.kt`).
- **Ask for the size you draw.** Thumbnails come at 160, 320 or 640 pixels (`?w=`), never the
  original.
- **Don't resync on a glance.** iOS does not resync after merely inactive states such as Control
  Center (`ios/App/WallabyApp.swift`).

### Storage, memory, and startup

- **Unwrap the Keystore key once per process.** Asking the Keystore for every file cost far more
  time and battery than the encryption itself. Files are sealed with a data key that the Keystore
  wraps (`android/data/KeystoreSealer.kt`).
- **Rewrite the smallest file.** A progress save rewrites only the summary; the store's index is
  written at most once a minute while only reading.
- **Decode images at the size drawn, off the main thread.** iOS downsamples into an `NSCache`
  (`ios/Screens/Thumbnail.swift`); Android decodes with `inSampleSize`, caps responses at 6 MB, and
  uploads with `prepareToDraw()` off the main thread.
- **Give memory back when asked.** `onTrimMemory` keeps a quarter of the image cache when the UI is
  hidden and none in the background (`android/app/WallabyApplication.kt`).
- **Compile the app's own code ahead of time.** A baseline profile
  (`apps/mobile/android/src/main/baseline-prof.txt`, installed by `profileinstaller`) covers
  `com.vibewatch.wallaby`.
- **Open caches off the main thread at startup**, and build formatters once.

## Web performance

- **Prefetch on intent, not on sight.** Every page renders per request, so prefetching every link
  that scrolls into view costs a server render per card. `apps/web/components/link.tsx` wraps Next's
  `Link` and prefetches only when a pointer enters, a touch starts, or the link gets focus.
- **Let the browser skip off-screen cards.** `.entry-card` has `content-visibility: auto` with
  `contain-intrinsic-size: auto 170px` (360 px in the grid); `auto` makes the browser remember each
  card's real size.
- **Responsive, lazy images.** Covers are `<img>` with `srcSet`, `sizes`, `loading="lazy"` and
  `decoding="async"` (`components/entry-card.tsx`); the reader's hero image gets
  `fetchPriority="high"`. `next/image` is not used: it would fetch any site's images through the
  server.
- **No backdrop blur over scrolling content.** Bars that content scrolls under use a solid surface;
  `backdrop-filter` there costs a composite every frame.
- **Don't block first paint on optional fonts.** The CJK web font was replaced by the system's CJK
  fonts: even split by Unicode range it delayed every first paint, and Chinese pages downloaded dozens
  of pieces. Reading typefaces a reader may pick are loaded with `preload: false` (`app/layout.tsx`).
- **Service worker: cache what is content-addressed, never what is private.** `/_next/static/` is
  cache-first because its names are hashes, other assets are stale-while-revalidate, the cache is
  capped at 400 entries, and private pages are never cached but still use navigation preload so they
  are not requested twice (`apps/web/public/sw.js`).
- **Poll with backoff, and not while hidden.** `lib/polling.ts` waits 2 s three times, then 5, 10 and
  20 s, doesn't count time while the tab is hidden, and stops when the reader leaves.
- **At most one update per frame.** The reading progress bar writes its `transform` in
  `requestAnimationFrame` and re-renders only when the whole percent changes; streamed answers draw
  once per frame; a ticking countdown is its own small component.
- **Keep only nearby audio.** Speech is about 3 MB a minute. The web speech queue keeps the previous,
  current and next paragraph and revokes the rest's blob URLs (`SpeechQueue.keepOnly` in
  `apps/web/lib/ondevice-tts/queue.ts`); download progress is passed on per whole percent.
- **Keep identities stable across server re-renders.** A star or tag change re-renders the page on
  the server; memoizing annotations, providers and histories by value stops that from re-parsing the
  article or restoring scroll again (`components/article-annotator.tsx`, `reading-progress.tsx`).
- **Stream large responses.** Text exports are written 100 entries at a time instead of built in
  memory, which could take down a shared host; a test checks the stream is byte-identical to the
  whole render (`streamExport` in `apps/web/lib/exports.ts`).
- **Make derived images once, atomically, with long-lived caching.** Thumbnails are WebP at three
  fixed widths (so a link can't ask for arbitrary resizes), written next to the original through a
  temporary file and a rename, made once even when a page of cards asks at the same time, and
  served with an ETag and `immutable` caching. Images that can't be made are remembered, with a cap
  (`apps/web/lib/article-images.ts`).

## Offline-first data on the phones

The phones apply every change locally first and send it later. The details are in
[Mobile apps](../architecture/mobile.md#offline); these are the rules that kept it from losing work.

- **Changes are typed and fold as they are queued.** Progress keeps the higher fraction, tag
  additions and removals cancel out, a delete drops the article's pending edits, a highlight added
  and deleted offline is never sent, and the same link saved twice becomes one save
  (`OfflineStore.addChange` in `shared/offline/OfflineStore.kt`).
- **Send deltas, not replacements.** An offline tag edit used to replace the whole list and wipe tags
  added on another device. The API takes `addTags` and `removeTags` (`PATCH /api/entries/:id`), and
  rejects mixing them with `tags`.
- **Bounded concurrency that keeps order.** Up to four changes to different subjects go together;
  highlights, queue edits and deletes go alone (`Library.independentRun`).
- **Know which changes are not idempotent.** Sending a highlight twice makes two, so the queue is
  saved right after each highlight is sent. Other changes are safe to resend.
- **Retry everything that isn't a clear refusal.** A change is dropped only on a 4xx with an API
  error code, other than 401, 403, 408, 425 and 429. Before this, a sign-in proxy's redirect or HTML
  page deleted the queue. Redirects aren't followed, and refused highlights and links are reported to
  the reader (`Library.refusal`).
- **Show a stuck change instead of holding everything behind it.** After three failures with the
  instance answering, the change is shown with **Try again** and **Drop this change**.
- **A rejected token keeps the changes.** The store is cleared except the changes and their owner
  (`clearKeepingChanges`), and they are sent after reconnecting.
- **Park changes per instance and account.** Switching instance parks the other owner's changes and
  restores this one's, so a change is never sent as a different account. Moves are atomic, and the
  owner file is deleted last, so an interrupted switch completes on the next start
  (`OfflineStore.adoptChanges`).
- **Survive damaged files.** An unreadable index drops the kept articles but keeps the changes; an
  unreadable change log is moved aside for bug reports, never overwritten.
- **Serialize writes, and remove only what was sent.** On iOS network replies resume on several
  threads, and two writes of the same list lost a change ("No such file or directory"). Every write
  takes one lock and goes through a temporary file. A sync removes exactly the changes it sent
  (`updateChanges { current -> current - done }`), so changes made while it was sending stay.
- **Never replace a key on a transient error.** `KeystoreSealer.unwrap` treats only permanent
  failures as a lost key; a busy Keystore throws. Replacing the key on a transient error made every
  unsent change unreadable.
- **Make sync observable without leaking content.** Every request carries an `X-Request-Id`, and the
  app keeps a 200-line diagnostic log without article text, links or tokens, which **Copy
  diagnostics** includes with a sync report (`shared/diagnostics/Diagnostics.kt`).
- **Test against a fake instance, and with real threads.** `LibraryTest` runs the real client against
  an in-memory instance that can go offline; `OfflineStoreThreadsTest` writes from eight threads and
  checks nothing is lost.

## Server reliability

- **A failed pass never kills a loop.** Each worker loop logs a failure and retries with backoff from
  5 s to 5 minutes; a loop that exits on its own stops the worker so the container restarts it
  (`runWorkerLoop` in `apps/web/lib/worker-jobs.ts`).
- **Heartbeats prove progress, not just life.** The worker beats every 30 s, but skips beats while any
  loop has made no progress for 10 minutes, so a stuck loop turns the container unhealthy
  (`apps/web/lib/worker-heartbeat.ts`).
- **Long jobs take turns.** An import claim processes at most 50 items, then goes behind the jobs
  waiting. **Run now** queues the job first rather than running it inside the web request.
- **Shutdown hands work back without spending an attempt.** The abort signal reaches provider calls;
  items stranded by a crash are requeued after their claim expires.
- **An outage is not the item's fault.** When the AI provider is down, items go back without using an
  attempt and Studio pauses with backoff; each provider call has its own timeout, well inside the
  claim (`apps/web/lib/ai/llm.ts`).
- **Check and reserve quota in one step.** The credit check and a place among the reader's calls in
  flight are taken in one transaction under a row lock, and reservations expire, so a crash can't
  leak them (`claimAiCall` in `apps/web/lib/billing/entitlements.ts`).
- **Don't write on every read.** A token's last use is recorded at most once a minute.
- **SQLite: one connection, WAL, a busy timeout, and no interactive transactions on hot paths.** An
  interactive transaction held the write lock while Prisma's threads waited behind it, so concurrent
  sign-ins stalled until the timeout. Counters are now updated in a batched transaction
  (`recordThrottleFailure` in `apps/web/lib/auth-throttle.ts`).
- **Single-use claims are conditional updates.** Challenges, recovery codes and two-step time steps
  are claimed with `updateMany` on a condition and the count checked, so two requests can't both win.
- **Keep the two databases' migrations in step.** A test fails when a SQLite migration has no
  PostgreSQL migration of the same name (`apps/web/lib/prisma-migrations.test.ts`).
- **Logs are structured, carry a request id, and are scrubbed.** JSON lines with level, event,
  version, request and trace ids; error text has query strings, emails and credentials removed and is
  cut to 300 characters. Error bodies return the request id, so a reader's report finds the log line
  (`apps/web/lib/log.ts`, `request-context.ts`).
- **Metrics are protected, and compared in constant time.** Prometheus metrics need a token,
  compared as digests with `timingSafeEqual`; tracing is opt-in.

## Security

The full model is in [Security](../architecture/security.md). The practices that recur:

- **Check the address the socket uses.** Checking a hostname and letting the fetch look it up again
  lets a second DNS answer point at a private address (DNS rebinding). Outbound fetches use a
  dispatcher whose own lookup checks every address (`packages/extractor/src/public-dispatcher.ts`);
  non-HTTP clients such as IMAP resolve once and connect to the checked IP; headless Chromium goes
  through a local proxy that does the same, with WebSockets, service workers and QUIC off
  (`packages/extractor/src/browser-proxy.ts`).
- **Allow a list, not a block list.** Only addresses classed as public unicast are allowed, so new
  reserved ranges are refused without a change; cloud metadata endpoints are refused by name and
  address (`packages/extractor/src/url.ts`).
- **Count bytes as they arrive.** A chunked body has no Content-Length, so checking the header alone
  let an oversized upload be read in full. Bodies are counted while read and cancelled past a
  per-route limit (`apps/web/lib/request-body.ts`).
- **Trust only the proxy's own forwarding entry.** The client IP is taken from the right of
  `X-Forwarded-For`, counting the trusted proxy hops; the left-most entry is whatever the client
  sent.
- **Throttle so a stranger can't lock out the owner.** The low limit applies per account and address;
  the account as a whole has a much higher ceiling. Throttle keys are hashed.
- **Store secrets as hashes and show them once.** API tokens, feed tokens, share links, reset links
  and recovery codes. When feed tokens moved to hashes, the old ones were dropped, not kept.
- **Give links loaded without credentials a signature, an owner and a version.** Image links are an
  HMAC over the image, its owner, the owner's link version and a weekly expiry, so URLs stay stable
  for caching and bumping the version revokes them all (`apps/web/lib/media-access.ts`).
- **Codes work once.** A two-step code's time step is claimed atomically, so a code can't be replayed
  within its window.
- **Defence in depth for saved HTML.** Sanitizing first, then a per-request nonce CSP with
  `strict-dynamic`; saved pages can't use the app's ids or classes, and video frames are sandboxed.
  Exports escape spreadsheet formulas in CSV cells.
- **Pin the supply chain.** GitHub Actions are pinned by commit SHA with the version in a comment, and
  Dependabot proposes updates to `dev`. Signing keys live in an environment only `main` can enter.
- **Back up somewhere the server can't erase.** Nightly backups are encrypted to a key that is never
  on the VM and written to immutable storage with `If-None-Match: *`
  ([VM deployment](../operations/vm-deployment.md)).

## Interface and accessibility

- **One vocabulary everywhere.** The same action has the same words on every client (**Star** /
  **Remove star**, **Mark unread**, **Unfollow**), and the swipe directions match on both phones.
- **Strings and plurals live in resources.** Android uses `strings.xml` with `<plurals>`, iOS
  `Localizable.xcstrings`; counts are never built by concatenation.
- **Sizes scale with the reader's text size.** iOS uses `@ScaledMetric`; Android names sliders by the
  value they set. Titles are marked as headings for screen readers on both.
- **Announce state changes, not progress.** The listening live region says started, paused, stopped,
  voice switched; never each paragraph or word.
- **Respect the reader's settings.** Smooth scrolling follows reduced motion on the web, as motion
  does on iOS, and single-key shortcuts can be turned off (WCAG 2.1.4).
- **Accessibility is tested, not assumed.** axe runs on the main pages in light and dark themes and
  fails the build on serious findings (`apps/web/e2e/accessibility.spec.ts`); layout tests check
  there is no horizontal overflow at 360, 820 and 1440 px and that touch targets are at least 44 px
  (`apps/web/e2e/product-ui.spec.ts`). A full manual screen-reader audit has not been done yet.

## Testing

[Testing](testing.md) lists every suite. What made them useful:

- **Test against real dependencies where it matters.** Phone apps run against a seeded instance on an
  emulator and a simulator in CI, and the server's container is checked against PostgreSQL.
- **Make slow environments explicit.** CI runners are slower than a workstation: emulator tests wait
  out "isn't responding" dialogs, retry a dropped tap once from a fresh start, and print the screen
  on failure; bcrypt and concurrent SQLite tests have explicit timeouts.
- **Fake services answer like the real ones.** The fake instance answers one request at a time,
  because the real client sends from several threads.
- **Check the artifact, not just the build.** A release checks the APK's signature and that it
  carries only arm64, the IPA's bundle versions and contents, and that the published file matches
  `SHA256SUMS`.

## Releases and CI

The pipeline is described in [Releases](releases.md). What we learned building it:

- **Test once, and prove the released commit is what was tested.** The pull request into `main` runs
  the full CI; the merge commit is not tested again. Instead the release checks that its tree is
  identical to the tested head's (`scripts/release/verify-tested.sh`). Pushes to `dev` run only what
  their changes touch.
- **Versions live in tags.** The bot can't push to a protected `main`, and shouldn't: the release
  tags the tested merge commit and builds write the tag's version into each app. `main` changes only
  through pull requests.
- **Know GitHub's quirks.** A tag or push made with `GITHUB_TOKEN` starts no other workflow, so the
  release calls its builds as reusable workflows. A merged pull request is no longer listed on its
  CI runs, so the run's name records the pull request and its base. A job without a checkout has to
  be told the repository (`GH_REPO`). `gh run list --status` sees only a run's first attempt, so
  a run that passed on a rerun is looked up through the API.
- **Get the stack trace before guessing.** The minified Android build failed with a generic packaging
  error; `--stacktrace` showed Gradle's 2 GB heap running out while R8 shrank the app and its test
  APK at once. Guesses about runner disk and emulator memory were wrong.
- **Shrink what users download.** The x86_64 libraries in the APK served only the emulator and added
  20 MB; the APK now carries arm64 only, while the bundle keeps both for Google Play.
- **Check the values a tool fills in for you.** XcodeGen wrote version 1.0 into every iOS build until
  the release checked the bundle versions.
- **Try new release steps before the release needs them.** The unsigned iOS archive ran first on a
  temporary branch that called the reusable workflow.
