# User guide

How to use Wallaby on the web, from the browser companion, and on Android and
iOS. The screenshots were taken from a test instance filled with sample
articles: the web and Android ones locally, and the iOS ones on a simulator in
CI.

- [Sign in](#sign-in)
- [The library](#the-library)
- [Saving articles](#saving-articles)
- [Reading and highlighting](#reading-and-highlighting)
- [Listening](#listening)
- [Wallaby Studio](#wallaby-studio)
- [Tags, import, and export](#tags-import-and-export)
- [Settings and plans](#settings-and-plans)
- [On a phone's browser](#on-a-phones-browser)
- [The Android app](#the-android-app)
- [The iOS app](#the-ios-app)
- [The browser companion](#the-browser-companion)

## Sign in

![The sign-in page](images/web/sign-in.png)

Sign in with your username or email address and your password. Your
instance's administrator creates the accounts; there is no public sign-up. If
two-factor authentication is on for your account, Wallaby asks for a code from
your authenticator app or your email next.

## The library

![The Unread view in list layout](images/web/library.png)

The sidebar holds the library's views:
- **Unread**, **Starred** and **Archive**
- **All entries**
- **Annotated**: articles with highlights
- **Untagged**
- **Listen queue**

The tags you use most are listed under **Tags**.

- **Continue reading** at the top opens the article you left, at the place you
  left it.
- **Search** (press <kbd>/</kbd>) finds words in titles, text, tags, and sites.
  Put a phrase in quotes to match it exactly.
- **Advanced filters** narrow the list by reading time, dates, site, language,
  or extraction state.
- **Sort** by saved date, title, reading time, or publication date.
- Switch between the list layout and the grid layout:

![The Unread view in grid layout](images/web/library-grid.png)

Each article has buttons to star, archive, add to the listen queue, open the
original, and share. Tick several articles to tag, archive, or delete them
together; **Undo** reverses the last bulk action.

Keyboard users can press <kbd>?</kbd> anywhere to see every shortcut. In the
library:
- <kbd>j</kbd> and <kbd>k</kbd> move between articles, and <kbd>o</kbd> opens one.
- <kbd>s</kbd> stars and <kbd>e</kbd> archives.
- <kbd>g</kbd> then <kbd>u</kbd>, <kbd>s</kbd>, <kbd>a</kbd>, or <kbd>l</kbd>
  jumps to a view.

## Saving articles

![The save form](images/web/save.png)

Choose **Save a link**, paste an article's address, and add tags if you like.
Wallaby fetches the page and keeps a clean, readable copy. You can also drop a
PDF onto the form: Wallaby rebuilds its headings and paragraphs and keeps the
original file.

Saving an address you already saved adds any new tags to the existing article
instead of making a copy.

Other ways to save:
- **Bookmarklet.** Drag **Save to Wallaby** from **Help** to your bookmarks
  bar.
- **Installed web app.** Use your phone's **Share** menu.
- **[The browser companion](#the-browser-companion)** and **[the phone
  apps](#the-android-app)**.
- **Feeds and newsletters.** Subscribe under **Settings → Subscriptions** and
  **Newsletters**; new articles arrive in the library on their own.

## Reading and highlighting

![The reader with highlights and notes](images/web/reader.png)

The reader shows the article in your chosen typeface, size, spacing, and width.
Adjust these under **Settings → Reading & library**. Your place is saved as you
read, so another device opens at the same spot.

- **Highlight** by selecting text. Add a note in the **Notes** panel.
- **Export highlights as Markdown** for Obsidian and other note-taking apps.
- The toolbar stars, archives, fetches the article again, shares a public link,
  opens the original, and deletes.
- <kbd>n</kbd> and <kbd>p</kbd> step to the next and previous article in the list
  you came from, and <kbd>b</kbd> goes back.

Dark mode follows your system, or choose it with the theme buttons at the
bottom of the sidebar:

![The reader in dark mode](images/web/reader-dark.png)

## Listening

![Listening with the natural voice](images/web/listening.png)

Choose **Listen** to have the article read aloud. The paragraph being read is
highlighted, and with the natural voice so is each word. The listening bar
lets you:
- skip between paragraphs and change the speed;
- set a sleep timer;
- switch between the **natural voice** (part of the Plus and Pro plans) and
  your browser's own voices.

The natural voice runs on your device, so the article never goes to a
speech service. It reads English (four voices) and Chinese (six voices).
Articles in other languages use your browser's voices.

**Add to queue** builds a playlist that plays articles one after another:

![The listen queue](images/web/queue.png)

Drag articles, or use their arrow buttons, to reorder the queue; play or remove any of them. Wallaby remembers where you
stopped in each article, on every device.

## Wallaby Studio

Studio is the optional assistant (Plus and Pro plans). It only works from what
you saved, and it shows where each statement comes from.

### Summaries and questions

![A summary and a cited answer in the Assistant panel](images/web/studio.png)

Open the **Assistant** tab beside an article:
- **Summarize** gives a short summary, key points, and questions to ask next.
- **Ask this article** answers your question from the article alone. Each
  numbered citation links to the paragraph it came from.
- Under **Studio** you can make a briefing doc, study guide, FAQ, timeline, or
  mind map, or a two-host **audio overview** that plays with the natural voice.

### Parallel translation

![The article with its Chinese translation under each paragraph](images/web/translation.png)

**Translate** puts a translation under each paragraph, so you can read both
side by side. Choose the language in **Settings → Reading & library**.

### Ask my library

![An answer drawn from several saved articles](images/web/ask-library.png)

**Ask my library** answers a question from everything you saved, or from
one tag. Each citation names the article it came from. **Notebooks** collect
several articles to ask about and make documents from together.

## Tags, import, and export

![The tag index](images/web/tags.png)

**Tags** lists every tag with its article count. Rename, merge, or delete tags
there, and set up **Automatic tags** in Settings to tag new articles by rules, such as
their site or reading time.

![Import and export](images/web/import-export.png)

**Import & export** brings a library from Wallaby, wallabag, Pocket, Instapaper,
Omnivore, Pinboard, Shaarli, elCurator, or browser bookmarks. Imports run in the
background, so you can keep reading. Exports cover the whole library, or the
current view from the library's **Export results**, in JSON, CSV, XML, EPUB,
PDF, Markdown, or plain text.

## Settings and plans

![Settings](images/web/settings.png)

**Settings** covers:
- your profile, password, and two-factor authentication;
- reading preferences and listening options;
- highlight export templates;
- subscriptions, newsletters, and your private feed;
- API tokens and site credentials for sites that need a login.

![Connecting a phone with a QR code](images/web/connect-phone.png)

**Settings → API access** creates tokens for apps. After you create one, scan
its QR code with your phone's camera to connect the Android or iOS app in one
step.

![Plans and credits](images/web/plans.png)

**Plans** shows your plan and the Studio credits left this period, and what
each feature costs. Saving, reading, listening with your browser's voices,
feeds, and exports are always free. Something that fails is not charged.

## On a phone's browser

| Library | Reader |
| --- | --- |
| ![The library on a phone's browser](images/web/mobile-library.png) | ![The reader on a phone's browser](images/web/mobile-reader.png) |

On a narrow screen, the sidebar becomes a bar at the bottom. Install Wallaby
from your browser's menu (**Add to Home screen** or **Install app**) to save
from the **Share** menu.

## The Android app

| Connect | Library | Reader |
| --- | --- | --- |
| ![Confirming the instance to connect to](images/android/connect.png) | ![The library](images/android/library.png) | ![The reader](images/android/reader.png) |

**Connect.**
- Scan the QR code from **Settings → API access**. The app asks you to confirm
  the instance before it connects.
- Or type your instance's address and paste a token.
- The token is encrypted with a key kept in the phone's secure hardware.

**Library.**
- **Unread**, **Starred**, **Archive**, and **All** sit along the bottom.
- Swipe an article right to star it or left to archive it.
- **Save a link** saves an address, or use **Share → Save to Wallaby** from any
  app.

| Listening | Listen queue | Settings |
| --- | --- | --- |
| ![Listening with the natural voice](images/android/listen.png) | ![The listen queue](images/android/queue.png) | ![Settings](images/android/settings.png) |

**Listening.**
- Tap the headphones to listen. The phone speaks with the natural voice, with
  the sentence shown and each word highlighted.
- Playback continues in the background and from the notification.
- The bar has the voice, paragraph skipping, a sleep timer, and the speed.
- The first Chinese article downloads the Chinese voice once, on Wi-Fi, and
  shows the download's progress.

**Settings** has:
- **Keep articles for offline**: on Wi-Fi, the app keeps your listen queue and
  newest unread and starred articles with their voice, up to the storage limit
  you choose.
- Archiving articles when they finish playing.
- A daily briefing.
- The translation language.
- Whether to share usage counts with your instance.

| Studio | Audio overview | Parallel translation |
| --- | --- | --- |
| ![A Studio summary](images/android/studio.png) | ![An audio overview](images/android/audio-overview.png) | ![A parallel translation](images/android/translation.png) |

The sparkle button opens **Studio**:
- a summary with questions to ask next;
- **Ask**, with citations;
- **Audio overviews**, which you can play now or add to the queue.

**⋮ → Translate** shows a translation under each paragraph.

## The iOS app

The iOS app (iOS 17 and newer) has the same screens and features as the Android
app, on the same shared core. Connect it the same way: scan the QR code, or
type the address and paste a token.

| Connect | Library | Reader |
| --- | --- | --- |
| ![The connect screen](images/ios/connect.png) | ![The library](images/ios/library.png) | ![The reader](images/ios/reader.png) |

| Listening | Listen queue | Settings |
| --- | --- | --- |
| ![Listening with the natural voice](images/ios/listen.png) | ![The listen queue](images/ios/queue.png) | ![Settings](images/ios/settings.png) |

| Studio | Audio overview | Parallel translation | A Chinese article |
| --- | --- | --- | --- |
| ![A Studio summary](images/ios/studio.png) | ![An audio overview](images/ios/audio-overview.png) | ![A parallel translation](images/ios/translation.png) | ![A Chinese article](images/ios/reader-chinese.png) |

Where it differs from Android:
- Listening shows on the lock screen, in Control Center, and in CarPlay, and
  keeps playing in the background.
- **Share → Wallaby** saves links and PDFs from any app through the app's share
  extension.
- Background app refresh keeps articles offline, and voices are downloaded only
  on networks that are not metered.

[The mobile README](../apps/mobile/README.md#ios) covers building it.

## The browser companion

The Chrome and Firefox companion saves the current page or any link to your
library, from the toolbar button, the right-click menu, or
<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>.

![The companion's settings, connected to an instance](images/extension/options.png)

**Connect it once.** Open the companion's settings and enter your instance's
address and an API token from **Settings → API access**. Allow access to your
instance when the browser asks. The token stays in this browser's local
extension storage and is not synced.

| Before saving | After saving |
| --- | --- |
| ![The popup on an article, with tags](images/extension/popup.png) | ![The popup once the article is saved](images/extension/popup-saved.png) |

**Saving.**
- The popup shows the page you are on.
- Add tags, mark it as a favorite or already read, and choose **Save article**.
- Once it is saved, you can update its tags, open it in the reader, or remove it.
- **Save content from this page** sends the readable part of the page from your
  browser instead of having the server fetch it. Use it for articles you are
  signed in to read. Your cookies are never sent.

[The companion's README](../apps/extension/README.md) covers installing it.
