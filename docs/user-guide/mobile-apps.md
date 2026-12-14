# Using the Android and iOS apps

The apps connect to your own Wallaby instance. They read and listen to your
library offline, save links and PDFs from any app, and bring Studio to your
phone. Android needs version 8.0 or newer, and iOS needs version 17 or newer.
Both apps have the same screens; [where they differ](#where-android-and-ios-differ)
is listed at the end.

## Connect

| Android | iOS |
| --- | --- |
| ![Confirming the instance to connect to on Android](../images/android/connect.png) | ![The connect screen on iOS](../images/ios/connect.png) |

Enter your instance's address (such as `https://read.example.com`), your
username or email, and your password, and tap **Sign in**. If your account has
two-step verification, enter the code from your authenticator app, a recovery
code, or the code emailed to you. Signing in creates a token named after the
phone (such as "Pixel 9 (Android app)"); the password isn't kept. The token is
listed under **Settings → API access** on the web.

Or connect with a token instead: choose **API token**, then

1. In Wallaby on the web, open **Settings → API access** and create a token
   for this phone.
2. Scan the QR code shown next to it with your phone's camera. The app opens
   and asks you to confirm the instance before it connects.

Or type the address and paste the token on the connect screen.

The first time you connect, a short introduction shows what the app can do;
tap **Skip** to go straight to your library.

The token is encrypted with a key kept in the phone's secure hardware. To
disconnect, choose **⋮ → Disconnect** (Android) or **⋯ → Disconnect** (iOS);
revoking the token on the web also disconnects the app.

## The library

| Android | iOS |
| --- | --- |
| ![The library on Android](../images/android/library.png) | ![The library on iOS](../images/ios/library.png) |

- **Unread**, **Starred**, **Archive**, and **All**, with search and pull to
  refresh. **Continue reading** opens the article you left.
- Swipe an article to act on it: on Android, right to star and left to
  archive, with **Undo**; on iOS, left to archive and right to queue, and a
  long press shows every action.
- **Save a link** saves an address, with tags.
- **Tags**: long-press an article, or open the reader's menu, and choose
  **Add tags** (or **Tags**). Pick from your tags, most used first, or type a
  new one. The tag button at the top shows only articles with one tag; tap
  the tag's chip to show them all again. Tags work offline too.
- From any app, **Share → Wallaby** saves the first link in what you share,
  or a PDF, and offers to read it now. Tap a few of your tags on the card, or
  type one, before it closes.
- **Follow this site**, on the share card, subscribes to the site's RSS or
  Atom feed, so its new posts arrive in your library. **Settings → Sites you
  follow** lists them, with any feed that failed its last check, to unfollow.
- Long-press an article and choose **More from** its site to show only that
  site's articles; tap the site's chip to show every site again.
- When the instance can't be reached, the library shows the articles kept on
  the phone, and changes you make are sent once it is back.

## Reading

| Android | iOS | A Chinese article on iOS |
| --- | --- | --- |
| ![The reader on Android](../images/android/reader.png) | ![The reader on iOS](../images/ios/reader.png) | ![A Chinese article on iOS](../images/ios/reader-chinese.png) |

The reader shows the saved copy in your theme and resumes where you left off,
on any device. **Aa** (or **Text settings**) changes the size, typeface, and
line spacing. The menu stars, archives, shares, opens the original, adds the
article to the listen queue, shows your highlights, and deletes.

To highlight, switch to the text view, select words, and tap **Highlight**.
In **Highlights**, tap a highlight to jump to it, or tap its pencil to add or
edit a note. Highlights and notes work offline
too, in articles kept on the phone, and reach the web once you are back
online. If an article's text changed meanwhile, the app tells you which
highlights could not be saved and lets you copy their words.

**Today's review**, at the top of Unread, brings back a few old highlights each
day, as on the web. Tap one to open its article there, then **Remembered** or
**See again**. Answers work offline and are sent once you're back online. Turn
it off, choose how many a day, or add them to the briefing under
**Settings → Highlight review**.

## Listening

| Android | iOS |
| --- | --- |
| ![Listening on Android](../images/android/listen.png) | ![Listening on iOS](../images/ios/listen.png) |

Tap the headphones to listen. The phone speaks with Wallaby's natural voice:
the sentence being read appears under the article, with the spoken word
highlighted.
- The bar holds the voice, previous and next paragraph, the next article in
  the queue, the speed (0.8× to 2×), and a sleep timer.
- English has four voices and Chinese six. The first Chinese article
  downloads the Chinese voice once, on Wi-Fi, and shows its progress.
- Listening continues in the background, on the lock screen, and from
  headphones; it pauses for calls.

| Android | iOS |
| --- | --- |
| ![The listen queue on Android](../images/android/queue.png) | ![The listen queue on iOS](../images/ios/queue.png) |

The **Listen queue** is shared with the web: play it all, reorder it, or
remove articles.

### The Continue listening widget

![The Continue listening widget on Android](../images/android/widget.png)

Add **Continue listening** from your home screen's widget list (on iOS, small
or medium). It shows what plays next: the article you were listening to and how
much of it you have heard, or the first one in your queue once that is done.
Its button plays and pauses without opening the app, and the lock screen and
headphone controls carry on as usual. It also says how many more are in your
queue and how today's briefing is doing (being made, ready and how long, or
why there is none).

The widget shows only what the app keeps on the phone and sends nothing
itself; it catches up when you listen, leave the app, or the app checks for
the briefing in the background. Until the app is connected it says **Open
Wallaby to connect**.

## Studio

| Summary | Audio overview | Parallel translation |
| --- | --- | --- |
| ![A Studio summary on Android](../images/android/studio.png) | ![An audio overview on iOS](../images/ios/audio-overview.png) | ![A parallel translation on iOS](../images/ios/translation.png) |

The sparkle button opens **Studio**:
- **Summary**, with questions to ask next;
- **Ask**, with citations;
- **Audio overview**: make one, play it, or add it to the queue.

In the library, the sparkle button **Ask your library** answers a question from
everything you saved, or, while the library shows one tag, from the articles
with that tag. Tap a citation to open the article at that paragraph; **Clear**
starts a new conversation. It needs a connection to your instance.

**Translate**, in the reader's menu, shows a translation under each paragraph.
Credits are shared with the web; see [Using Wallaby Studio](studio.md).

## Settings

| Android | iOS |
| --- | --- |
| ![Settings on Android](../images/android/settings.png) | ![Settings on iOS](../images/ios/settings.png) |

- **Archive articles when finished** listening.
- **Daily briefing**: an audio overview of your recent saves each morning
  (Pro). With **Notify me** on, the phone tells you when it's ready (tap
  to play it), or why there isn't one today (out of credits, not on your
  plan). Nothing is said on a day with nothing new. The phone checks your
  instance itself, without a push service, so on iPhone the notice can come
  later than the briefing: iOS decides when apps refresh in the background.
- **Keep articles for offline**: on Wi-Fi, the app keeps your listen queue,
  then the newest unread and starred articles, with their voice and their
  pictures, within the storage limit you choose. **Save now** fills it at
  once, and **Clear** empties it. Very large pictures (over 1.5 MB) and
  pictures beyond an article's first 12 stay online only.

The library and kept articles open at once, from what the phone already has,
and update when your instance answers; on a slow connection you can start
reading straight away. Changes you make offline (archiving, stars, tags,
progress, highlights) are sent when you are back online, several at a time.

Searching offline looks through the titles, tags, highlights and text of the
articles kept on the phone. On iPhone, kept articles also show up in
Spotlight search, with their highlights; tapping one opens it in Wallaby.
Disconnecting or clearing offline data removes them from Spotlight.
- **Translate into**: the language for parallel translations.
- **Share usage counts with my instance**: minutes listened and features used,
  never what you read.

These settings are saved on your instance, so they follow you to other phones
and the web.

## Where Android and iOS differ

| | Android | iOS |
| --- | --- | --- |
| Playback controls | Notification, lock screen, Bluetooth, Android Auto | Lock screen, Control Center, CarPlay |
| Saving from other apps | **Share → Save to Wallaby** | **Share → Wallaby** (the share extension) |
| Keeping articles offline | Background work on Wi-Fi with enough battery | Background app refresh on networks that are not metered |
| Where the token is kept | Android Keystore | iOS Keychain, on this device only |
