# Design decisions

This page records the decisions that shape Wallaby: what we chose, why, and what
it costs. [Architecture](../architecture/overview.md) shows how the parts fit together.
Each entry follows the same short form: **Decision**, **Why**, and
**Trade-offs**. When a decision changes, update its entry in place instead of
adding a new one. Wallaby is still in testing, so it keeps no compatibility
layers (see [the last entry](#no-compatibility-while-in-testing)).

## Goals

1. **A reading tool you own.** One instance per person, family or team. Your
   articles, highlights and listening history stay on it.
2. **Calm reading and listening.** The reader, the voice and the queue should
   work well enough to be someone's main reading app, including for people who
   rely on a screen reader, a magnifier or a dyslexia-friendly typeface.
3. **Help that stays grounded.** Studio's AI features only use what you saved,
   and they cite it.
4. **The same library everywhere.** On the web, in the browser companion, and
   on Android and iOS, with offline reading and listening on phones.

## Self-hosted, accounts created by an administrator

**Decision.** Wallaby runs as your own instance. Nobody can sign up: the first
administrator claims the instance with a one-time code that only the server log
shows, and creates every other account.

**Why.** A reading history says a lot about a person. Keeping it on hardware you
control, with no open sign-up form to attack, is the simplest privacy guarantee
we can make.

**Trade-offs.** You have to run a server. [VM deployment](../operations/vm-deployment.md) and
[Production operations](../operations/production.md) document a path that works.

## One set of domain functions behind both pages and API

**Decision.** Server-rendered pages change data through server actions. Every
other client uses a [JSON API](../reference/api.md). Both call the same functions in
`apps/web/lib/`.

**Why.** Rules such as "saving a known URL merges its tags", credit checks and
sanitizing must not drift between the web UI and the apps.

**Trade-offs.** `lib/` modules may not depend on request objects. The API routes
stay thin adapters over them.

## SQLite for development, PostgreSQL for production, one schema

**Decision.** `prisma/schema.prisma` is written for SQLite. The PostgreSQL
schema and its migrations are generated from it. The few differences between
the engines, such as search and case-insensitive matching, live in
`lib/database-provider.ts`.

**Why.** Tests and local setup start in seconds and need no services, while
production gets a real server database with backups.

**Trade-offs.** The release gate runs the container against PostgreSQL to catch
anything specific to one engine.

## Our own extraction engine on a shared rule corpus

**Decision.** `@wallaby/extractor` applies the CC0 graby site configs, with XPath
rules per site, and falls back to Readability. When a site refuses the server or
is gone, it reads the page from the Internet Archive's latest capture and labels
it as such.

**Why.** Thousands of hand-tuned site rules beat any single heuristic. Owning
the engine lets us make fetching safe and handle PDFs and multi-page articles.

**Trade-offs.** The corpus needs upkeep. Scripts mirror upstream, retire configs
for sites that no longer exist, and check live pages
([Extraction](../architecture/extraction.md#site-rules)).

## Outbound fetches only reach the public internet

**Decision.** Every server-side fetch (articles, images, feeds) may only reach
public addresses. The address is checked again on the open connection, not just
on the DNS answer.

**Why.** A read-it-later server fetches any URL a user hands it, which makes it
a textbook server-side request forgery target. Checking only at DNS lookup can
be beaten by answers that change between lookups.

**Trade-offs.** Articles on private intranets can't be saved by address. The
browser companion can capture them from the tab instead.

## The voice runs on the reader's device; the server only plans it

**Decision.** Article audio is never made on the server. Every client runs the
same models: Paradee-8M (English) and Kokoro-82M v1.1-zh (Chinese), both on
ONNX Runtime. Turning text into model tokens needs eSpeak-NG (English) or jieba
(Chinese). The browser does this for English itself. For the phones, and for
Chinese in the browser, the server makes a *speech plan*: the tokens for each
paragraph and which tokens each word covers.

**Why.**
- *Privacy.* Article text goes only to your own instance.
- *Cost.* Making audio for every saved article on a server is expensive.
  Phones make it for free.
- *Offline.* A phone holding a plan can speak with no network.
- *Exact highlighting.* Every client times words from the model's own
  durations, so the spoken word lights up in the same place everywhere.
- *Smaller apps.* Keeping eSpeak-NG and jieba on the server keeps them out of
  the apps.

**Trade-offs.**
- The apps need the instance to plan an article before they can read it for the
  first time. The worker plans queued articles ahead of time, and phones keep
  plans offline.
- The browser's single-threaded WebAssembly makes the Chinese voice about 2.4×
  slower than real time, so it pauses between paragraphs.

## Speech plans are cached by content and revalidated with ETags

**Decision.** Plans are keyed by entry, voice, model, and the SHA-256 of the
article's paragraphs. They are stored gzipped in `SpeechPlanCache` and served
with an `ETag`.

**Why.** Planning a long article takes seconds, but a plan changes only when the
text, the voice or the model changes. With ETags, a phone refreshing its offline
copy pays only for a `304`.

**Trade-offs.** A plan is valid only for one exact model version. A client with
another model must not use it, which is why the model's name is part of the key.

## The Chinese model is downloaded once, not bundled

**Decision.** Paradee (8.5 MB) ships inside every client. The Kokoro Chinese
graph is 127 MB in int8 for phones and 339 MB in float32 for browsers.
- The server fetches it once from a pinned revision and checks it by SHA-256.
- Devices download it from the server when they first need it, and check the
  same hash.
- Phones download it only on unmetered networks.

**Why.** Most readers never need Chinese, and Hugging Face is not reachable
everywhere (set a mirror with `WALLABY_SPEECH_MODEL_MIRROR`).

**Trade-offs.** The first Chinese article on a device waits for a large
download. The apps show its progress.

**Alternatives considered.**
- **VITS AISHELL-3:** 29 MB and fast, but a plainer voice, and its export
  doesn't return durations.
- **MeloTTS:** its training data isn't named, and its export doesn't return
  durations.
- **Matcha-TTS Baker:** its data is for non-commercial use only.
- **CosyVoice and F5-TTS:** far too large for a phone; F5-TTS's weights are
  also non-commercial.

Kokoro was the only candidate with permissive code, weights, and data, and with
per-token durations.

## A shared Kotlin core with native interfaces on each phone

**Decision.** `apps/mobile/shared` is Kotlin Multiplatform. It holds the API
client, the offline library, reader parsing, the listen session and the speech
engines. Android draws its interface with Jetpack Compose and iOS with SwiftUI,
both on the same core.

**Why.**
- The hard parts (offline sync, speech timing, queue logic) are written and
  tested once, and those tests run the real voice model.
- Each platform's own media stack does what readers notice most: Media3
  notifications and audio focus on Android; Now Playing, CarPlay and background
  audio on iOS.
- A cross-platform UI toolkit would have meant rewriting the existing Android
  code and wrapping those media APIs anyway.

**Trade-offs.**
- Two UI codebases.
- Changing a shared Kotlin signature can break Swift callers. On a Linux
  development host, only CI catches that.

## Offline first on phones, with sealed storage and a change log

**Decision.** Phones keep the listen queue, the newest unread and starred
articles, and their speech plans on disk, within a storage limit. Changes made
offline apply locally first and are replayed in order once the instance is
reachable again. Stored data is encrypted with a Keystore key on Android and by
Data Protection on iOS.

**Why.** Listening happens on the move: trains, flights, poor signal. A reading
list also deserves the same protection as the token.

**Trade-offs.** When the same article was changed on two devices, the last write
wins. That is acceptable for stars, archive state and progress.

## Studio: one provider, one model, prompts tuned against an evaluation

**Decision.** The server uses a single text provider and model for every Studio
feature. Today this is `gpt-6-luna` on Azure AI Foundry, signed in through
Entra ID with a service principal, so no API key exists. Prompts live in
`lib/ai/prompts.ts` and are tuned with a billed evaluation
(`scripts/prompt-evaluation/`). It runs every feature on articles written for
the purpose, in English and Chinese, and scores the output.

**Why.**
- One model keeps cost and behaviour predictable.
- The evaluation catches regressions a single manual try would miss, such as a
  Chinese podcast drifting into English or short articles getting padded
  summaries.
- Entra ID means there is no long-lived key to leak. The service principal can
  only call that one resource.

**Trade-offs.**
- Prompt changes cost a little money to check; one full run is well under a
  dollar.
- Adding another model later means running the evaluation against it before
  routing any traffic to it.

## Grounded answers with numbered citations

**Decision.** Every Studio prompt is built from the reader's saved text, cut into
the same numbered paragraphs the reader and the voice use. Answers cite `[n]`.
Asking the whole library retrieves paragraphs with the full-text index and BM25,
not embeddings.

**Why.**
- Citations let readers check what the answer says.
- The same paragraphs everywhere means a citation jumps to exactly what was
  quoted.
- Without embeddings, no article text is sent to a provider just to build an
  index, and there is no vector store to run.

**Trade-offs.** Lexical retrieval misses some matches where the question uses
different words from the article. The [retrieval
evaluation](../architecture/studio.md#library-retrieval) measures how often.

## Credits, charged only on success

**Decision.** Studio plans grant monthly credits. Every call is checked against
them first, and a call that fails costs nothing. Listening, saving, reading,
feeds and exports stay free.

**Why.** AI calls cost the instance real money. Credits make that cost visible
without metering the core reading experience.

**Trade-offs.** Prices per feature are fixed estimates, not exact token counts.

## A lean runtime image

**Decision.** One image runs both the web server and the worker:
- an Alpine base with Node, npm, and only the dependencies that the Next.js
  standalone output and the compiled operator scripts actually trace to;
- migrations run at start-up;
- operator commands keep their npm names but run compiled JavaScript, not tsx;
- `INSTALL_CHROMIUM=true` switches the whole build to Debian, for
  browser-rendered extraction.

**Why.** Shipping the full production dependency tree made the image about
895 MB. Tracing the dependency closure brought each database profile to about
625 MB (−30%), with every operator command still available. The release gate
holds the image to a size budget.

**Trade-offs.** Native modules (sharp, canvas, Prisma's engines) must be built
for the same C library as the runtime, which the build checks right after
installing. A separate tools image for migrations would save more, but would
add a second artifact to deploy.

## Product metrics stay on the instance

**Decision.** Usage events (minutes listened, features used) are stored on the
instance and rolled up into daily totals. The raw events are dropped after 90
days. No article content is recorded, and readers can opt out.
See [Product metrics](../operations/metrics.md).

**Why.** The instance's administrator needs to know whether listening and Studio
are used. Nobody else needs to.

**Trade-offs.** There is no cross-instance view of usage.

## Accessibility is a release requirement

**Decision.** The library, reader, Studio and settings must pass axe with no
critical or serious WCAG 2.1 A/AA findings, in light and dark themes, in the
end-to-end suite.
- Everything works from the keyboard.
- Listening announces state changes, but never each word.
- Readers can choose Atkinson Hyperlegible or OpenDyslexic, spacing, and a
  background tint.

**Why.** Goal 2: people who depend on assistive technology should be able to use
Wallaby as their main reading tool.

**Trade-offs.** Automated checks find only part of what matters. A full manual
audit with a screen reader has not been done yet.

## The interface: paper, ink, and one accent

**Decision.**
- A warm paper background, near-black ink, and one terracotta accent.
- Mona Sans for the interface, and the system's Chinese typeface for Chinese.
- A serif for article text by default.
- Light, dark and system themes, applied before the first paint.
- All fonts are self-hosted.

**Why.** A reading tool should get out of the way. The accent marks only what
can be acted on. Serving fonts locally means readers never contact a font CDN.

**Trade-offs.** Chinese looks a little different on each system (PingFang,
Microsoft YaHei, Noto Sans CJK). A self-hosted Chinese typeface was dropped:
even split by Unicode range, its style sheet held up every first paint and a
Chinese page downloaded dozens of pieces, which costs time and battery.

## No compatibility while in testing

**Decision.** Until the first stable release, every change updates every caller
and deletes the old path. There are no legacy settings, renamed-field shims or
dual APIs. The phone apps and the server are released together.

**Why.** Compatibility code costs the most in the early stage, when designs
still change weekly, and it hides which path is actually used.

**Trade-offs.** An app older than its server may break. Testers update both.
This entry will be replaced by a versioning policy before the first stable
release.
