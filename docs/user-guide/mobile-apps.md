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
phone (such as "Google Pixel 9 (Android app)" or "iPhone (iOS app)"); the
password isn't kept. The token is listed under **Settings → API access** on the web.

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
  refresh. **Continue reading**, at the top of Unread, opens the articles you
  started where you left them.
- Above the list, the order button sorts it **Newest first**, **Oldest first**,
  **Shortest first** or **Longest first**, remembered for each view. The
  chips show only articles that take **Under 5 min**, **5–15 min**, or
  **Longer** to read; tap the chip again to show every length. Both work
  offline, on the articles kept on the phone.
- Swipe an article to act on it, the same on both phones: right to **Star**
  (or **Remove star**) and left to **Archive** (or **Mark unread**, in
  Archive). Archiving, starring or marking unread offers **Undo** for a few
  seconds. A long press shows every action.
- **Several at once**: long-press an article and choose **Select several**
  (on iOS also **More → Select articles**), then tap others, or select every
  listed one. Archive (or mark unread), star, tag, add to the listen
  queue, or delete them together; archiving and starring offer one **Undo**
  for all of them, and deleting asks first. It works offline too: the
  changes are sent once the instance is back.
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

**Continue reading**, at the top of Unread, lists up to five articles you
started and haven't finished (more than 2% and less than 95% read), on any
device including the web, the most recently read first. Tap one to carry on
where you left off. It works offline, with what this phone knows.

Near the end of an article opened from the library, **Archive and next**
archives it and opens the next article in the same list (it's also in the
menu). To archive articles as soon as you reach the end, turn on
**Settings → Reading → Archive articles read to the end**. Listening has its
own setting for articles heard to the end.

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
  headphones. Next and previous there (and a double tap on AirPods or
  earbuds) move by a paragraph, as in the app; the queue moves on to the next
  article by itself. A call pauses it, and it carries on afterwards only if it
  was playing.
- An article in the queue that can't be played (its text or voice didn't
  load) is skipped for the next one, saying why; after three in a row,
  listening stops instead.
- **Highlight sentence** keeps the sentence being read as a highlight on the
  article, without looking at the screen. On Android it is a button on the
  media notification, the lock screen and Android Auto. On iPhone, say "Hey
  Siri, highlight this in Wallaby" (works through AirPods), or use the button
  where iOS shows it, such as CarPlay. Asking twice for the same sentence
  keeps one highlight, and it works offline like any highlight.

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
- **Keep articles for offline**: on Wi-Fi, and in the background only while
  the phone charges, the app keeps your listen queue,
  then the newest unread and starred articles, with their voice and their
  pictures, within the storage limit you choose. **Save now** fills it at
  once, and **Clear** empties it. Very large pictures (over 1.5 MB) and
  pictures beyond an article's first 12 stay online only.
- **Translate into**: the language for parallel translations.
- **Share usage counts with my instance**: minutes listened and features used,
  never what you read.
- **About → Copy diagnostics** puts a short report on the clipboard to paste
  into a bug report: the app, system and instance versions, changes waiting
  to be sent, the last failure and the last crash, and the app's recent log
  lines. It holds no article text, links or token. Each request the app makes
  carries an `X-Request-Id`, and the report names the one that failed, so your
  administrator can find it in the instance's log.

The library and kept articles open at once, from what the phone already has,
and update when your instance answers; on a slow connection you can start
reading straight away. Changes you make offline (archiving, stars, tags,
progress, highlights) are sent when you are back online, several at a time.
Tags are sent as what you added and removed, so tags added on another device
meanwhile stay. If your instance fails on one change three times in a row,
the library says which kind of change it is and what the instance answered;
**Try again**, or **Drop this change** to let the ones after it through.

Searching offline looks through the titles, tags, highlights and text of the
articles kept on the phone. On iPhone, kept articles also show up in
Spotlight search, with their highlights; tapping one opens it in Wallaby.
Disconnecting or clearing offline data removes them from Spotlight.

The language, briefing, review and usage settings are saved on your instance,
so they follow you to other phones and the web.

### Live Activity (iPhone)

While Wallaby reads aloud, the lock screen and the Dynamic Island show the
article, how far through it you are, a play and pause button, and the sleep
timer counting down. It goes away when listening stops. Turn Live Activities
off for Wallaby in the iPhone's Settings if you don't want it.

### App lock

**Settings → App lock → Lock Wallaby** asks for your fingerprint or face, or
your phone's PIN, pattern, password or passcode, to open Wallaby: when it
starts, and when you come back after the time you choose (immediately, or
after 1, 5 or 15 minutes). While it's on, the recent apps screen and the app
switcher show no picture of what you were reading. Your phone needs a screen
lock. The widget, the lock screen player and the Live Activity still show the
title of what is playing.

### Saving with no connection

A link you save with no connection (from the share sheet, a copied link,
**Save a link** or the Save link shortcut) is kept on your phone: the card says
**Saved on this phone**, and the library lists links waiting to be sent above
your articles. They go to your library, with any tags you picked, as soon as
the phone is back online. On Android that happens in the background. On
iPhone it happens the next time Wallaby opens or refreshes in the background.
A link saved twice before it is sent is saved once.

### Book passages

To keep a passage from a paper book, choose **Add a book passage** from the
library's **⋮** / **More** menu (or the **Book passage** shortcut) and
**Photograph the page**, or choose a photo. Wallaby reads the page's text on
your phone; nothing is sent anywhere until you add the passage. Trim the text
to the lines you want, name the book (books you've added to before are
offered), and optionally give the page and a note. Words broken across lines
are joined back up.

Each book is one article in your library, holding its passages in the order
you added them, and each passage is a highlight on it with your note. Book
passages come back in the daily highlight review, go to Obsidian with your
other highlights, and Ask cites them by page.

### Saving a copied link

When you come back to Wallaby with a new link copied, a card asks **Save the
link you copied?** once for that link, and only if it isn't saved already.
Turn it off in **Settings → Saving**. On Android, Wallaby reads the clipboard
only when it changed, and on Android 12 and later only when Android says it
holds a link. On iPhone, Wallaby only checks that the copy looks like a link;
the link itself is read when you tap **Paste**, so iOS doesn't ask.

### Shortcuts

- **Android**: long-press the app icon for **Continue listening**, **Listen
  queue**, **Today's briefing**, **Save copied link** and **Book passage**. Select text with a
  link in it in any app and choose **Save to Wallaby** from the selection
  menu to save that link.
- **iPhone**: Siri and the Shortcuts app know **Continue listening**,
  **Highlight sentence**, **Play today's briefing**, **Save link** (the
  link you give, or the one you copied) and **Add a book passage**, with no setup: for example "Play my
  Wallaby queue". Add them to the Action button or to automations, such as
  playing your queue when the car's Bluetooth connects.

## Where Android and iOS differ

| | Android | iOS |
| --- | --- | --- |
| Playback controls | Notification, lock screen, Bluetooth, Android Auto | Lock screen, Control Center, CarPlay |
| Saving from other apps | **Share → Save to Wallaby**, the text selection menu, the **Save copied link** shortcut | **Share → Wallaby** (the share extension), the **Save link** shortcut |
| Highlight sentence | Media notification, lock screen, Android Auto | Siri and Shortcuts, CarPlay |
| Reading a book page | ML Kit text recognition (bundled Latin-script model) | Vision text recognition |
| Keeping articles offline | Background work on Wi-Fi while charging | Background processing while charging, not in Low Power Mode; voices only on networks that are not metered |
| Where the token is kept | Android Keystore | iOS Keychain, on this device only |
