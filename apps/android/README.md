# Wallaby for Android

A native client for your own Wallaby instance: browse the library, read saved
articles, star and archive them, and save links from any app's **Share** menu.
It talks to the [JSON API](../docs/API.md) with a personal API token and has no
server of its own.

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

## Build

Requires JDK 17 and the Android SDK with platform `android-37.1`
(`sdkmanager "platforms;android-37.1"`). Point Gradle at the SDK with
`ANDROID_HOME` or a `local.properties` file containing `sdk.dir=…`.

```sh
cd apps/android   # or, from the repository root: npm run android:build
./gradlew :app:testDebugUnitTest :app:lintDebug   # unit tests and lint
./gradlew :app:assembleDebug                      # app/build/outputs/apk/debug/app-debug.apk
```

Install the debug build with `adb install app/build/outputs/apk/debug/app-debug.apk`.
CI builds the same APK on every push and uploads it as the
`wallaby-android-debug` artifact.

A signed, minified release build reads its key from the environment, so no key
material lives in the repository:

```sh
export WALLABY_ANDROID_KEYSTORE=/path/to/release.keystore
export WALLABY_ANDROID_KEYSTORE_PASSWORD=… WALLABY_ANDROID_KEY_ALIAS=… WALLABY_ANDROID_KEY_PASSWORD=…
./gradlew :app:assembleRelease
```

Android 8.0 (API 26) and newer are supported.
