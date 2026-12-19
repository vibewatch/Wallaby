# Mobile apps

The Android and iOS apps share their non-UI code as a Kotlin Multiplatform
core, `apps/mobile/shared`. Each app draws its own native interface on top of
it. They talk only to the reader's own instance, through the
[JSON API](../reference/api.md), with a personal API token. How to build them is
in [the mobile README](../../apps/mobile/README.md).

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

## The shared core

| Package | What it does |
| --- | --- |
| `core.api` | `WallabyApi`, the HTTP client with typed models. Responses that may not have changed are fetched with an `ETag` |
| `core.library`, `core.offline` | `Library` merges the instance with `OfflineStore`. Changes made offline are kept in order and replayed once the instance can be reached |
| `core.reader` | `ReaderDocument` and `ArticleText`: the saved HTML as paragraphs, matching the server's `articleParagraphs` |
| `core.listen` | `ListenSession`: paragraph-by-paragraph playback, the queue, audio overviews, the sleep timer, and progress reports |
| `core.speech` | The Paradee and Kokoro engines, speech plans, and word timing from the models' durations ([Listening](listening.md)) |
| `core.studio` | Summaries, questions, translations, and audio overviews over `/api/ai/*` |

Android uses the core's JVM build. iOS links it as the static framework
`WallabyCore`, which Xcode builds with Gradle in its first build phase.

## Offline

- `OfflineStore` keeps entries, reader content, the text view's paragraphs,
  highlights, speech plans, the queue, and the pending changes on disk. An
  article's summary and its HTML are separate files, so lists never read
  article text. The index of sizes and last use is written once per batch of
  changes, and when only reading, at most once a minute.
- The first page of each list (a view, with its tag or site) is kept as last
  seen, for the 12 most recent lists. The library shows it at once and
  refreshes it from the instance; changes made on the phone are applied to the
  kept pages. Searches always ask the instance. Offline, a list is its kept
  page and then the other kept articles that belong in it; only those whose
  text is kept open.
- Offline, a search (`Library.searchKept`) needs every word in a kept
  article's title, site, tags, highlights or text, and ranks matches in that
  order. On iOS, `Spotlight` indexes the kept articles
  (`Library.searchableArticles`: up to 20,000 characters of text, highlights,
  tags) after each prefetch, replacing the index so evicted ones leave it, and
  empties it on disconnect or Clear. A result opens through
  `AppModel.requestedEntry`.
- The reader shows a kept article at once and swaps in the instance's copy
  when it answers, keeping the reading position.
- Stars, archive state, progress, queue edits, and highlights apply locally
  first. When the same article was changed on two devices, the last write
  wins.
- A highlight made offline gets a `local-` id and is drawn from the selection's
  place in the paragraphs. When it is sent, later edits to it are renamed to
  the instance's id; one made and removed offline is never sent. If the
  instance refuses it (`quote_not_found`, because the article's text changed),
  it is dropped and the reader is told, with its words to copy.
- A link saved with no connection (`Library.save` returns null) is queued as a
  `Save` change, with its tags; the same link saved again before it is sent
  folds into one with the tags of both. The library lists waiting links
  (`LibraryState.waiting`), and loading the first page of a list sends queued
  changes first, so a sent link shows up in it. Android also schedules
  `SyncWork`, a one-time job that runs once a network is connected.
- The day's highlight review is kept as last seen. An answer given offline
  leaves the list at once and is queued like any change; one the instance
  refuses (the highlight was deleted) is dropped.
- Stored data is sealed. Android encrypts it with an AES-GCM data key, which
  is kept wrapped by a Keystore key and unwrapped once per process rather than
  for every file (`KeystoreSealer`). iOS uses file protection until first
  unlock and excludes the files from backups.
- Background work keeps the queue, then the newest unread and starred
  articles, offline with their speech plans, within the reader's storage
  limit. Articles come 20 to a request (`GET /api/entries?ids=…`); their
  paragraphs, highlights and plans are fetched three articles at a time, and
  only the coroutine running the work writes to the store. On a network that
  isn't metered, an article's images (up to 12, 1.5 MB each and 6 MB in all)
  are kept with it as `data:` URIs; the token is never sent with them. Offline,
  the reader gets the article with the kept images in place of their
  addresses (`ArticleImages`), so the web views need no file access.
- Changes made offline fold as they are queued: an article's flags and tags
  into one change, its progress into one, and nothing after it is deleted.
  `sync()` sends article updates, progress and review answers for different
  articles four at a time; highlights, queue edits and deletions go alone and
  in order. The queue file is written once at the end, and right after each
  highlight, since sending one twice would make two. Selecting several
  articles goes through `Library.updateAll`, `tagAll`, `enqueueAll` and
  `deleteAll`: the same per-article calls, four at a time, inside one store
  batch, so offline each still folds into its own change. Android uses WorkManager, on an unmetered network while charging.
  iOS uses a background processing task that needs a network and external
  power and skips Low Power Mode, and `NetworkCost` skips voice downloads on
  costly networks.

## Playback

| | Android | iOS |
| --- | --- | --- |
| Session | Media3 `PlaybackService`, a foreground service with a media notification | `MPNowPlayingInfoCenter` and remote commands |
| Controls | Lock screen, Bluetooth, Android Auto | Lock screen, Control Center, CarPlay |
| Audio output | `AudioTrack` | `AVAudioEngine` with a time-pitch unit for speed |
| Interruptions | Audio focus | Pauses for calls and when headphones are unplugged |
| Highlight sentence | The session's custom command `PlaybackService.HIGHLIGHT`, a media button preference (bookmark icon) | `bookmarkCommand`, and the `HighlightListeningIntent` App Intent |
| Car | Android Auto browses through the `MediaLibraryService` | `CarPlayScene` (a `CPTemplateApplicationScene`): today's briefing and the queue, and unread, by title and site; it needs Apple's CarPlay audio entitlement, not yet in `project.yml` |
| App lock | `AppLocks` and `BiometricPrompt` (biometric or device credential) in `MainActivity`, a `FragmentActivity`; `setRecentsScreenshotEnabled(false)`, or `FLAG_SECURE` before Android 13 | `LAContext` `.deviceOwnerAuthentication`; `PrivacyCover` while the scene isn't active |
| Live Activity | None | `ListeningLiveActivity` in the widget extension, started and updated by `LiveListening` only when what it shows changes |
| Copied links | `CopiedLinks` reads the clipboard only when its timestamp changed and, on Android 12+, when it is classified as a link | `detectPatterns(for: probableWebURL)`, then a `PasteButton`; no paste prompt |
| Shortcuts | Static launcher shortcuts (`res/xml/shortcuts.xml`); `PROCESS_TEXT` on `ShareActivity` | `WallabyShortcuts` (`AppShortcutsProvider`): continue listening, highlight, briefing, save link, add a book passage |
| Book passages | `PassageScreen`; `TextScan` reads the photo with ML Kit's bundled Latin text recognizer; the camera app writes to a `FileProvider` cache file, deleted once read | `PassageScreen`; `TextScan` with `VNRecognizeTextRequest`; `UIImagePickerController` for the camera, `PhotosPicker` for photos |
| Archive and next | `LibraryModel.after(id)` (the next unarchived article listed) for a reader opened straight from the library; `ReaderSettings.archiveRead` | The same through `AppModel.libraryModel`; `AppSettings.archiveRead` |
| Continue reading | `Library.continueReading()` (`GET /api/entries?view=reading`, kept as the `reading` page; offline, with the phone's own progress) loaded with the first Unread page into `LibraryState.reading`; `LibraryModel.progressed` moves the article just read to the front | The same; `ContinueReadingRow` |
| Order and reading time | `LibraryState.order`/`length` (`LibraryOrder`, `ReadingLength`) sent as `sort`/`minRead`/`maxRead`, applied to kept articles offline; only the newest-first, every-length page is kept; `LibraryOrders` remembers each view's order | `AppSettings.order(of:)`; `RefineRow` |

Both platforms keep the sentence through `Library.highlightListening`, which
quotes the narrator's current sentence with context from the article's
paragraphs (the kept ones offline) and returns an existing highlight of the
same words instead of making a second.

When to lock is shared: `core.security.AppLock` locks from the start of the
process when the lock is on, and on coming back after the chosen minutes away;
going away while it is asking doesn't count, so the system's own credential
screen can't lock it again.

## Connection and security

- The instance address and token are stored encrypted:
  - **Android:** with a Keystore key. The app's data is excluded from backups
    and device transfer.
  - **iOS:** in the Keychain, after first unlock and on this device only. The
    Keychain access group `com.vibewatch.wallaby.shared` is shared with the
    share extension.
- Signing in with the account (`AccountSignIn` in the shared module) posts the
  username and password, then the two-step code if asked, to `POST /api/tokens`
  and keeps only the token it returns, named after the device. Both apps show
  a one-time introduction after the first connect.
- A `wallaby://connect?url=…&token=…` link (the QR code in **Settings → API
  access**) fills in both. Since any web page can open such a link, the app
  shows the instance and connects only after the reader confirms.
- Instances must use HTTPS. Plain HTTP is allowed only for `localhost`,
  `127.0.0.1`, and the emulator's `10.0.2.2`.
- Requests don't follow redirects, so the token reaches only the address the
  reader connected.
- Thumbnails are fetched without the token or any cookies.
- The reader is a WebView (Android) or `WKWebView` (iOS) with JavaScript off,
  under a content security policy that loads only images and media. Links open
  in the browser.
- ONNX Runtime's telemetry is removed on both platforms.

## The Continue listening widget

The shared core's `ListenWidgets` turns the session, the last track heard
(`OfflineStore.lastListen`, written by `ListenWidgetFeed` as listening
moves), the kept queue, and the latest briefing (`Library.latestBriefing`) into
one `ListenWidget`; `ListenWidgetFeed.toggle` is the widget's button. Neither
widget makes a request.

| | Android | iOS |
| --- | --- | --- |
| Widget | Jetpack Glance, `ContinueListeningWidget`, in the app's process | WidgetKit extension `WallabyWidget`, which links neither the shared core nor ONNX Runtime |
| Data | Read from the graph; `updateAll` when the feed changes | The app writes the widget as JSON into the App Group `group.com.vibewatch.wallaby` and reloads the timeline |
| Button | An `ActionCallback` through `PlaybackService`, like the app's controls | `ToggleListeningIntent`, an `AudioPlaybackIntent` the app performs |
| Refresh | Listening, leaving the app, and the hourly briefing and prefetch work | Listening, leaving the app, and background refresh |

## The iOS share extension

The share extension saves links and PDFs up to 25 MB with plain `URLSession`,
so it doesn't load the Kotlin runtime. It reads the connection from the shared
Keychain group. When there is no connection (a `URLError` such as
`notConnectedToInternet`), it keeps the link and its tags in the App Group
(`SavedOffline`). The app hands them to `Library.save` when it becomes active
or refreshes in the background, and from then on they wait with its other
offline changes.

## Platform specifics

- **Android** supports API 26 and newer, and is built for 64-bit Arm phones and
  x86_64 emulators. ONNX Runtime's native library is 36–45 MB per CPU type, so
  32-bit builds are left out.
- **iOS** supports iOS 17 and newer. The project is generated from
  `ios/project.yml` with XcodeGen. ONNX Runtime comes from Microsoft's NuGet
  package, pinned by SHA-256 (`ios/scripts/fetch-onnxruntime.sh`).
