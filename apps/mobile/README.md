# Wallaby for Android and iOS

Native clients for your own Wallaby instance, on a shared Kotlin Multiplatform
core. This README covers building and testing them. How to use them is in the
[user guide](../../docs/user-guide/mobile-apps.md), and how they are built is
in [Architecture → Mobile apps](../../docs/architecture/mobile.md).

## Layout

- `shared/`: the core both apps run, in Kotlin Multiplatform. It holds the API
  client, the offline library, the reader document, the listen session and
  queue, the speech engines, and Studio. Android uses its JVM build; iOS links
  it as the static framework `WallabyCore`.
- `android/`: the Android app, with Jetpack Compose and Media3.
- `ios/`: the iOS app, its share extension (`WallabyShare`), and the Continue
  listening widget (`WallabyWidget`, which reads what the app writes into the
  App Group and links neither the shared core nor ONNX Runtime), in SwiftUI,
  generated with XcodeGen from `ios/project.yml`.

## Build iOS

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
unit tests (`WallabyTests`) speak with the bundled voice and check the core from
Swift, and the UI tests (`WallabyUITests`) check a fresh install opens on the
connect screen (`LaunchTests`) and, given a seeded server through
`TEST_RUNNER_WALLABY_E2E_URL`, `_TOKEN`, `_USERNAME`, and `_PASSWORD`, sign in,
read, listen, queue, change settings, select several articles, and answer
today's review (`LiveServerTests`, skipped without a server). `DocsScreenshots`
takes the documentation's screenshots and is skipped unless
`TEST_RUNNER_WALLABY_DOCS_*` is set. CI runs all of them on every push, in the
`ios` job, against a seeded server.

To run on a phone, set your team in the project's signing settings. The app and
its share extension share the Keychain group `com.vibewatch.wallaby.shared`,
and all three targets share the App Group `group.com.vibewatch.wallaby`.

### iOS releases

Each release ([docs/development/releases.md](../../docs/development/releases.md)) runs
`.github/workflows/ios-release.yml` for its tag. It archives the app for devices without signing
and attaches it to the GitHub Release as `wallaby-ios-unsigned-X.Y.Z.ipa`. Without an Apple
Developer Program membership there is nothing to sign it with, so it does not install on an iPhone
as it is: re-sign it with a sideloading tool (Sideloadly, AltStore) and your own Apple ID. With a
free Apple ID the app expires after 7 days and has to be re-signed, and the share extension and
widget need the App Group, which a free Apple ID may not allow. Publishing through TestFlight needs
a paid membership.

## Build Android

Requires JDK 17 and the Android SDK with platform `android-37.1`
(`sdkmanager "platforms;android-37.1"`). Point Gradle at the SDK with
`ANDROID_HOME` or a `local.properties` file containing `sdk.dir=…`.

```sh
cd apps/mobile   # or, from the repository root: npm run mobile:build
./gradlew :shared:jvmTest :android:lintDebug   # shared tests and Android lint
./gradlew :android:assembleDebug               # android/build/outputs/apk/debug/android-debug.apk
```

Focused offline-queue, playback-start, and account-lifetime regressions:

```sh
./gradlew :shared:jvmTest --tests '*LibraryTest' --tests '*LibraryListenBackendTest' --tests '*ListenSessionTest' --tests '*LibraryModelTest' --tests '*OfflineStoreThreadsTest'
# On a device/emulator, without a live Wallaby server:
./gradlew :android:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.vibewatch.wallaby.app.AccountGraphTest
```

Account switches join the previous graph's loads (including its library list and
background workers) before clearing the shared offline store. Late token
rejections from an obsolete graph cannot disconnect its replacement.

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

Each release ([docs/development/releases.md](../../docs/development/releases.md)) runs
`.github/workflows/android-release.yml` for its tag:

- The version name comes from the tag (`v1.2.3`), and the version code is `major * 10000 + minor * 100 + patch`.
- The full CI ([ci.yml](../../.github/workflows/ci.yml)) has already run VoiceModelTest on an emulator against the
  minified release build, to catch R8 rules that break the voice. Locally:
  `./gradlew -Pwallaby.testBuildType=release :android:connectedReleaseAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.vibewatch.wallaby.speech.VoiceModelTest`.
  That flag adds `proguard-instrumented.pro`, so the published APK is built separately without it.
- The signed APK and the AAB are attached to the release's GitHub Release. The APK carries only
  64-bit Arm (`-Pwallaby.abis=arm64-v8a`), since x86_64 is only for the emulator and would add
  20 MB; the AAB keeps both, and Google Play hands each device its own.

It runs in the `android-release` environment, which only workflows running from `main` can enter. Its secrets are of that environment (Settings → Environments → android-release), not of the
repository, so no other workflow can read them:

- `ANDROID_KEYSTORE_BASE64`: the keystore, base64-encoded.
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

Release APKs are signed with the certificate `CN=Wallaby, O=Vibewatch`, SHA-256
`f3f6592df4739c97554430f58e96e49bb06d19ba9c70f9751ecd69b800e769cf`. Check a download with
`apksigner verify --print-certs wallaby.apk`.

GitHub Releases is the only channel so far. Google Play (upload the AAB) and F-Droid (needs a
reproducible build and a review of the ONNX Runtime binary) are still open decisions, and there is no
in-app update check.

Android 8.0 (API 26) and newer are supported.
