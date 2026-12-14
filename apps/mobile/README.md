# Wallaby for Android and iOS

Native clients for your own Wallaby instance: browse the library, read saved
articles, listen to them, star and archive them, and save links and PDFs from any
app's **Share** menu. They talk to the [JSON API](../../docs/API.md) with a personal
API token and have no server of their own.

See the [user guide](../../docs/USER_GUIDE.md#the-android-app) for screenshots, and
[Architecture](../../docs/ARCHITECTURE.md#the-phone-apps) for how the apps are built.

## Layout

- `shared/` — the core both apps run, in Kotlin Multiplatform: the API client,
  the offline library, the reader document, the listen session and queue, and
  the natural voice's planning and timing. Android uses its JVM build; iOS links
  it as the static framework `WallabyCore`.
- `android/` — the Android app, Jetpack Compose and Media3.
- `ios/` — the iOS app, SwiftUI, generated with XcodeGen from `ios/project.yml`.

The feature list below describes both apps; where they differ, the iOS section
says so.

- Unread, Starred, Archive, and All views with search, pull to refresh, and paging,
  article thumbnails, and a **Continue reading** card for the article you left
- Swipe an article right to star it or left to archive it, with Undo
- **Save a link** from the library, with tags, or paste one from the clipboard
- A reader that renders the saved copy in your theme, resumes where you left off,
  and reports reading progress back to the instance; adjust text size, serif or
  sans type, and line spacing with **Aa**
- Star, archive, share, open the original, and delete from the reader
- **Share → Save to Wallaby** from any app saves the first web link in what was
  shared, shows the saved article, and offers **Read now**
- **Listen** reads the article aloud with Wallaby's natural voice, made on the
  phone: the sentence being read shows under the article with the spoken word
  highlighted, with paragraph skipping, a sleep timer, a listen queue, and
  speeds from 0.8× to 2×. It speaks English (four US and UK voices) and Chinese
  (six Mandarin voices; the Chinese model is downloaded from your instance once,
  on Wi-Fi, with its progress shown). It comes with the Wallaby plans that
  include the natural voice.
- **Offline**: the listen queue and the newest unread and starred articles are
  kept on the phone with their voice, within a storage limit, and changes made
  offline are sent once the instance can be reached
- **Studio**: summaries, questions with citations, parallel translations, and
  audio overviews
- Light and dark themes that follow the system

## Connect

1. In Wallaby, open **Settings → API access** and create a token for this phone.
2. Scan the QR code shown next to the new token with the phone's camera. It opens
   the app with a `wallaby://connect` link carrying the instance address and the
   token. The app shows which instance the link points to and connects only
   once you confirm, since any web page can open such a link; it then verifies
   the address and token before saving them.

Or type the instance's address (`https://read.example.com`) and paste the token
on the app's connect screen.

To disconnect, choose **⋮ → Disconnect**. Revoking the token in Settings also
disconnects the app the next time it reaches the instance.

## Security

- The token is encrypted with an AES-GCM key held in the Android Keystore; the
  key never leaves it, and the app's data is excluded from backups and device
  transfer.
- Instances must use HTTPS. Plain HTTP is allowed only for `localhost`,
  `127.0.0.1`, and the emulator's host alias `10.0.2.2`, so development servers
  work.
- Requests do not follow redirects, so the token is sent only to the address you
  connected.
- Article thumbnails are fetched from the address the instance recorded for each
  article's preview image, without the token or any cookies.
- Saved articles are sanitized by the server. The reader also runs them in a
  WebView with JavaScript, file access, and storage disabled, under a Content
  Security Policy that loads only images and media. Links open in the browser,
  not inside the reader.

## Natural voice

Listening runs Paradee-8M v1.3 (Apache-2.0), the model the web reader uses, with
ONNX Runtime for Android. The model ships inside the app. Turning text into
phonemes needs eSpeak-NG, which the app does not include, so for each paragraph
the app asks your instance for a speech plan (`GET /api/entries/:id/speech`):
the model's input tokens and which of them each word is spoken in. The phone
makes the audio and times each word from the model's per-token durations, so
words light up exactly where the web reader lights them. The article text goes
only to your instance, which already has it.

ONNX Runtime for Android includes a telemetry client that reports to Microsoft.
The app removes it from its manifest and turns telemetry off, so it still
contacts nothing but your instance.

## iOS

The iOS app (iOS 17 and newer) has the same screens on the shared core:
connect (address and token, or the `wallaby://connect` QR link, confirmed
first), the library with its views, search, offline banner, and long-press
actions, the reader, Listen with the sleep timer and the queue, Settings, and
Studio. Differences from Android:

- Listening shows on the lock screen, in Control Center, and in CarPlay's Now
  Playing through `MPNowPlayingInfoCenter`, and keeps playing in the background.
  It pauses for calls and when headphones are unplugged.
- The reader is a `WKWebView` with JavaScript turned off; while an article is read
  aloud, the spoken sentence is found with the web view's own find-in-page.
- The connection lives in the Keychain (after first unlock, this device only), in
  an access group the **Share** extension shares. The extension saves links and
  PDFs up to 25 MB with plain `URLSession`, so it does not load the Kotlin runtime.
- The offline library is in Application Support with file protection until first
  unlock, excluded from backups. Background app refresh syncs changes, keeps
  articles offline, and announces the daily briefing.
- The natural voice runs on ONNX Runtime's C API (`ios/Wallaby/Speech/ParadeeEngine.c`),
  with telemetry turned off (`ORT_DISABLE_TELEMETRY` and `DisableTelemetryEvents`);
  playback is AVAudioEngine with a time-pitch unit for speed.

### Build iOS

Requires macOS with Xcode 26, JDK 17, and [XcodeGen](https://github.com/yonaskolb/XcodeGen)
(`brew install xcodegen`). The Android SDK is not needed.

```sh
cd apps/mobile
ios/scripts/fetch-onnxruntime.sh        # ONNX Runtime 1.32.0 for iOS, into ios/Vendor (checked by SHA-256)
./gradlew :shared:iosSimulatorArm64Test # the shared tests on the iOS simulator
cd ios && xcodegen generate && open Wallaby.xcodeproj
```

ONNX Runtime comes from Microsoft's official NuGet package
`Microsoft.ML.OnnxRuntime`, whose `runtimes/ios/native` folder holds the
xcframework; both the package and the xcframework are pinned by SHA-256. Its
CocoaPods download host serves a certificate for another domain, so it is not
used.

Xcode's first build phase runs Gradle to build `WallabyCore` and fetch the voice
model, and a later phase copies the model into the app. Tests run with
`xcodebuild test -scheme Wallaby -destination 'platform=iOS Simulator,name=iPhone 17'`:
unit tests speak with the bundled voice and check the core from Swift, and a UI
test checks a fresh install opens on the connect screen. CI runs both on every
push, in the `ios` job.

To run on a phone, set your team in the project's signing settings. The app and
its extension share the Keychain group `com.vibewatch.wallaby.shared`.

## Build Android

Requires JDK 17 and the Android SDK with platform `android-37.1`
(`sdkmanager "platforms;android-37.1"`). Point Gradle at the SDK with
`ANDROID_HOME` or a `local.properties` file containing `sdk.dir=…`.

```sh
cd apps/mobile   # or, from the repository root: npm run mobile:build
./gradlew :shared:jvmTest :android:lintDebug   # shared tests and Android lint
./gradlew :android:assembleDebug               # android/build/outputs/apk/debug/android-debug.apk
```

The build fetches the voice model (8.5 MB) from Hugging Face, pinned to one
revision and checked by SHA-256, or takes it from `apps/web/public/tts/` when the
web app has fetched it; set `WALLABY_TTS_MODEL_BASE_URL` to use a mirror. The shared
tests run the real model on the JVM build of ONNX Runtime; run it on a device or
emulator with `./gradlew :android:connectedDebugAndroidTest`.

The app is built for 64-bit Arm phones and x86_64 emulators: ONNX Runtime's
native library is 36–45 MB per CPU type, so 32-bit builds are left out. The
minified release APK is about 40 MB.

Install the debug build with `adb install android/build/outputs/apk/debug/android-debug.apk`.
CI builds the same APK on every push and uploads it as the
`wallaby-android-debug` artifact.

A signed, minified release build reads its key from the environment, so no key
material lives in the repository:

```sh
export WALLABY_ANDROID_KEYSTORE=/path/to/release.keystore
export WALLABY_ANDROID_KEYSTORE_PASSWORD=… WALLABY_ANDROID_KEY_ALIAS=… WALLABY_ANDROID_KEY_PASSWORD=…
./gradlew :android:assembleRelease
```

### Releases

Pushing a tag such as `android-v0.2.0` runs `.github/workflows/android-release.yml`:

- The version name comes from the tag, and the version code is `major * 10000 + minor * 100 + patch`.
- VoiceModelTest runs on an emulator against the minified release build, to catch R8 rules that break
  the voice. Locally: `./gradlew -Pwallaby.testBuildType=release :android:connectedReleaseAndroidTest`.
  That flag adds `proguard-instrumented.pro`, so the published APK is built separately without it.
- The signed APK, the AAB and `SHA256SUMS` are attached to a GitHub Release.

It needs these repository secrets:

- `ANDROID_KEYSTORE_BASE64`: the keystore, base64-encoded.
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

GitHub Releases is the only channel so far. Google Play (upload the AAB) and F-Droid (needs a
reproducible build and a review of the ONNX Runtime binary) are still open decisions, and there is no
in-app update check.

Android 8.0 (API 26) and newer are supported.
