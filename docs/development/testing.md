# Testing

Every suite, what it covers, and how to run it. CI (`.github/workflows/ci.yml`)
runs everything for a pull request into `main`, which is what a release relies on,
and for a push to `dev` only the jobs its changes touch, with `npm run verify` for
the web. The full run covers:

- the web suites through `npm run release`: unit and integration, extraction
  corpus, browser end-to-end, container, and PostgreSQL;
- the browser companion in Chromium and Firefox;
- the shared mobile core on the JVM and the iOS simulator;
- Android lint and a debug build, then on an emulator the voice tests against
  the minified release build, and `LiveServerTest` and
  `ContinueListeningWidgetTest` against a seeded server;
- iOS `xcodebuild test` (unit, system, UI, and live-server tests) against a
  seeded server.

In the release build's run, `ChineseVoiceTest` is skipped without the Chinese
model files. CI does not run the
billed AI prompt evaluation or the library retrieval evaluation
(`eval:library`).

| Suite | Where | Run |
| --- | --- | --- |
| Unit and integration | `apps/web/lib/**/*.test.ts`, `packages/extractor/tests/**/*.test.ts`, `packages/shared/src/**/*.test.ts`, `apps/extension/tests/**/*.test.ts`, `apps/obsidian/tests/**/*.test.ts` (Vitest; SQLite; IMAP against an in-process server) | `npm test` (part of `npm run verify`) |
| Extraction corpus | `packages/extractor-site-config` reconciled with the engine | `npm run test:site-configs` |
| Browser end-to-end | `apps/web/e2e/` (Playwright, desktop and mobile Chromium) | `npm run test:e2e` |
| Browser companion | `apps/extension/tests/*.spec.ts` (Chromium and Firefox) | `npm run test:extension`, `npm run test:extension:firefox` |
| Container and PostgreSQL | `apps/web/scripts/verify-container.ts`, `verify-postgresql.ts` | `npm run test:container`, `npm run test:postgresql` (part of `npm run release`) |
| Shared mobile core | `apps/mobile/shared/src/commonTest` | `./gradlew :shared:jvmTest`, `:shared:iosSimulatorArm64Test` |
| Android | instrumented tests (`androidTest`) and lint | `./gradlew :android:connectedDebugAndroidTest :android:lintDebug` |
| iOS | `WallabyTests` (unit and system), `WallabyUITests` (UI and live server) | `xcodebuild test -scheme Wallaby …` on a Mac; CI's `ios` job |
| AI prompts (billed) | `apps/web/scripts/prompt-evaluation/` | `npx tsx scripts/prompt-evaluation/evaluate.ts` |
| Library retrieval | `apps/web/lib/ai/library-evaluation.ts` | `npm run eval:library -w @wallaby/web` |

Unset AI provider variables (`ANTHROPIC_*`, `OPENAI_API_KEY`,
`AZURE_OPENAI_API_KEY`) before running tests, so none of them calls a real
model.

## The web server

- **Integration tests** (`*.integration.test.ts`) run against a migrated SQLite
  database. They cover entries, imports, search, annotations, feeds,
  newsletters, briefings, listening, setup, two-factor, password reset, and
  maintenance.
- **Studio** tests use stand-in provider clients:
  - `lib/ai/text-providers.test.ts`: provider selection, Azure and
    OpenAI-compatible settings, streaming, structured outputs, refusals, and
    content filters.
  - `lib/ai/studio.integration.test.ts`: plan gating, credits, failures that
    are not charged, ownership, cited answers, audio overview scripts, and
    Stripe webhooks.
  - `lib/ai/library.integration.test.ts`: retrieval on a 100-article library
    (it fails below 90% recall), filters, citations, and threads.
  - `lib/ai/translation.integration.test.ts`: paragraph alignment with one
    retry, the cache, billing by length, and the default language.

## Voices

- `lib/ondevice-tts/*.test.ts` covers text normalization, chunking, phonemes,
  and word alignment. It synthesizes speech with the real English model on
  ONNX Runtime in Node.
- `speech-plan.test.ts` checks that a server plan gives the model the same
  input as the browser, and times every word the same way.
- `zh/zh.test.ts` checks the Chinese front-end against misaki's own output:
  polyphones, 一/不, tone sandhi, erhua, numbers, and each character's tokens.
- The shared Kotlin tests check word timing against `SpeechFixtureData.kt`,
  which `npm run tts:mobile-fixture -w @wallaby/web` writes from a server plan
  and a browser model run. They run the real model on the JVM; `VoiceModelTest`
  does the same on an Android device.
- `KokoroModelTest` (JVM) and `ChineseVoiceTest` (Android) run the real
  Chinese model when its files are provided (`WALLABY_KOKORO_DIR`).

## Accessibility

`apps/web/e2e/accessibility.spec.ts` checks the library, reader, Studio panel,
and settings with [axe](https://github.com/dequelabs/axe-core), in light and
dark themes. Any critical or serious WCAG 2.1 A/AA finding fails it. Keyboard
paths (tabs, shortcuts, the skip link) are covered in the other end-to-end
tests. A manual screen-reader audit is still to be done.

## The browser companion

- **Chromium.** The acceptance suite loads the Chrome build into a persistent
  Chromium profile and runs it against an isolated production server.
  - It presses the real toolbar action for the `activeTab` grant, then shows
    the popup in a tab, because Playwright can't reach native popups.
  - Host permissions are pregranted in a disposable copy of the manifest.
- **Firefox.** The Firefox suite installs the real bundle through geckodriver
  0.37.1 or newer. Put it on `PATH`, or set `GECKODRIVER_PATH`.
- **Packaging.** Mozilla's `addons-linter` checks the Firefox package.
- **Expected warnings.** It reports two Readability `innerHTML` warnings in
  `capture.js`; those run on a detached copy of the page.

## The phone apps

- **iOS live-server tests.** `LiveServerTests` connects to a server that CI
  seeds with `apps/web/scripts/seed-mobile-e2e.ts`. It reads, listens with the
  natural voice, queues an article, changes settings, and checks Studio's
  notice. CI then checks the instance received the changes.
- **Android live-server tests.** `LiveServerTest` (in `androidTest`) runs on
  an emulator against the same seeded server, reached as `http://10.0.2.2:3400`.
  Each test starts from the seeded library. It signs in with the account (after
  a wrong password); highlights a paragraph and notes it, tags an article,
  filters by the tag, and answers today's review; plays and pauses the queue
  from the widget; saves through the launcher shortcuts and selected text from
  another app; sorts oldest first and filters by reading time; continues an
  article read elsewhere; archives and opens the next article; notifies why
  there is no briefing today; archives several articles at once and undoes it;
  keeps a link shared offline and sends it once back online; adds a passage
  from a photographed book page; and asks for the screen lock with the app
  lock on. A failed test runs once more from a fresh start. The server address and credentials come as instrumentation arguments
  (`wallabyUrl`, `wallabyToken`, `wallabyUsername`, `wallabyPassword`); without
  them the tests are skipped. CI then checks the instance received the changes.
- **Widgets.** `ListenWidgetTest` (shared) covers what the widget shows and its
  button against a session; `ContinueListeningWidgetTest` (Android, Glance's
  test library) what it draws; `LiveServerTest.widgetPlaysAndPausesTheQueue`
  that the button plays through the media session and pauses; and
  `CoreTests` (iOS) that the core's JSON reaches the widget's type through the
  App Group. The iOS widget itself and its intent are only built in CI, not
  driven by a test.
- **iOS system tests.** `SystemTests` speaks with the bundled voice and checks
  the shared core from Swift.
- **Android release build.** The full CI runs `VoiceModelTest` and
  `ChineseVoiceTest` against the minified release build, to catch R8 rules that
  break the voice, before a release signs that build. Only the voice tests run
  there: R8 strips and renames the app's internal members and the Compose test
  libraries the other tests reach into, so they run against the debug build.
- **Android media browsing.** `BrowseTreeTest` checks what Android Auto and
  other media browsers see; it needs a connected app or `wallabyUrl` and
  `wallabyToken`.

## The Obsidian plugin

- **Unit tests** (`apps/obsidian/tests`) cover merging an export into a note
  (the managed region, the front matter, missing markers), the sync's paging,
  deletions, and cursor, and the instance address.
- **In Obsidian.** There is no automated run in the app. Before a release,
  load `dist/` into a throwaway vault in Obsidian desktop, sync against a
  seeded server, write around the region, delete a highlight, and sync again.

## AI prompts

`scripts/prompt-evaluation/evaluate.ts` runs every Studio task through the
production prompts with the configured provider, which bills for it. The input
is purpose-written articles (`fixtures.ts`), covering figures, dates, an
opinion, Chinese, an instruction planted in an article, and a two-paragraph
item.

- **Automatic checks:** citations, counts, chronology, markup in scripts read
  aloud, source markers in summaries, and planted instructions that were
  obeyed.
- **Grading:** the model grades each output against criteria for its task.
- **Options:** `--only summary,podcast,…` runs some tasks, and `--label` names
  the result in `.tmp/prompt-evaluation/`.
- **Budget:** `WALLABY_EVAL_BUDGET` (default $1.50) stops a run before it costs
  more.

Run it after changing `lib/ai/prompts.ts` or the model.
