# Using Wallaby on the web

How to sign in, save, read, listen, and organize your library in the browser.
Studio's assistant has [its own guide](studio.md), and so do the
[phone apps](mobile-apps.md) and the [browser companion](browser-extension.md).

## Sign in

![The sign-in page](../images/web/sign-in.png)

Sign in with your username or email address and your password. Your
instance's administrator creates accounts; there is no public sign-up. If
two-factor authentication is on for your account, Wallaby asks next for a code
from your authenticator app or your email. **Forgot your password?** appears
when the instance can send email.

## The library

![The Unread view in list layout](../images/web/library.png)

The sidebar holds the library's views:
- **Unread**, **Starred**, and **Archive**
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
- **Read a random entry** opens one at random.
- Switch between the list layout and the grid layout:

![The Unread view in grid layout](../images/web/library-grid.png)

Each article has buttons to star, archive, add to the listen queue, open the
original, and share. Tick several articles to tag, archive, or delete them
together; **Undo** reverses the last bulk action.

## Saving articles

![The save form](../images/web/save.png)

Choose **Save a link**, paste an article's address, and add tags if you like.
Wallaby fetches the page and keeps a clean, readable copy. You can also drop a
PDF onto the form: Wallaby rebuilds its headings and paragraphs and keeps the
original file.

Saving an address you already saved adds any new tags to the existing article
instead of making a copy. A page that answers with an error is not saved. When a
site refuses Wallaby or has removed the page, Wallaby reads it from the Internet
Archive's latest copy, and the reader says so.

**YouTube videos** are saved as their transcript, in paragraphs, so you can read,
highlight, listen to, translate, and ask about them like articles. Each paragraph
starts with its time in the video; click it to watch from there. Wallaby prefers
captions people wrote in the language spoken, then YouTube's automatic captions,
and says when a video has none. The library shows a play icon and the video's
length. YouTube often hides transcripts from servers, so if a video arrives
without one, save it with the [browser companion](browser-extension.md) from the
video's page; it reads the captions in your browser.

Other ways to save:
- **Bookmarklet.** Drag **Save to Wallaby** from **Help** to your bookmarks
  bar.
- **The installed web app.** Use your phone's **Share** menu (see
  [On a phone's browser](#on-a-phones-browser)).
- **[The browser companion](browser-extension.md)** and **[the phone
  apps](mobile-apps.md)**.
- **Feeds.** Subscribe to a site under **Settings → Subscriptions**. Wallaby
  finds its feed from the site's address, and new articles arrive within the
  hour. OPML files import and export your subscriptions.
- **Newsletters.** Under **Settings → Newsletters**, connect a mailbox that
  receives your newsletters. Wallaby reads it over IMAP and saves each issue
  without its tracking pixels and unsubscribe footer.

## Reading and highlighting

![The reader with highlights and notes](../images/web/reader.png)

The reader shows the article in your chosen typeface, size, spacing, width,
and background tint. Set these under **Settings → Reading & library**. Your
place is saved as you read, so another device opens at the same spot.

- **Highlight** by selecting text. Add a note in the **Notes** panel.
- **Today's review** at the top of your library brings back a few highlights
  a week after you make them. Choose **Remembered** and one comes back after
  3, then 7, 21, and 60 days; **See again** brings it back tomorrow. Click the
  article's name to open it at the highlight. Choose how many a day, turn it
  off, or have the daily briefing close with one or two of them, under
  **Settings → Listening → Highlight review**.
- **Export highlights as Markdown** for Obsidian and other note-taking apps,
  or keep them in an Obsidian vault with the
  [Obsidian plugin](obsidian.md). Edit the template under
  **Settings → Highlights export**.
- The toolbar stars, archives, fetches the article again, shares a public
  link, opens the original, and deletes.
- **Edit title** and the tag field under the title change them in place.

Dark mode follows your system, or choose it with the theme buttons at the
bottom of the sidebar:

![The reader in dark mode](../images/web/reader-dark.png)

## Listening

![Listening with the natural voice](../images/web/listening.png)

Choose **Listen** to have the article read aloud. The paragraph being read is
highlighted and kept in view, and with the natural voice each word is too.
Click a paragraph to jump there. The listening bar lets you:
- skip between paragraphs and change the speed;
- set a sleep timer: 15 to 60 minutes, or the end of the paragraph or article;
- switch between the **natural voice** (Plus and Pro plans) and your browser's
  own voices.

The natural voice runs on your device, so the article never goes to a speech
service. It reads English (four voices) and Chinese (six voices); its first use
downloads it once. Articles in other languages use your browser's voices.

Listening keeps going while you move around the library: away from the article
the bar becomes a mini player, and your keyboard's and headphones' media keys
play, pause, and skip. The position is saved, so any device offers **Continue
from paragraph N**.

**Add to queue** builds a playlist that plays articles one after another:

![The listen queue](../images/web/queue.png)

Drag articles, or use their arrow buttons, to reorder the queue; play or remove
any of them. Finished articles leave the queue, and are archived if you turn on
**Settings → Listening → Archive articles when I finish listening to them**.

## Tags, import, and export

![The tag index](../images/web/tags.png)

**Tags** lists every tag with its article count. Rename, merge, or delete tags
there, and set up **Automatic tags** in Settings to tag new articles by rules,
such as their site or reading time.

![Import and export](../images/web/import-export.png)

**Import & export** brings a library from Wallaby, wallabag, Pocket,
Instapaper, Omnivore, Pinboard, Shaarli, elCurator, or browser bookmarks, with
tags, read and starred state, dates, and wallabag annotations. Imports run in
the background, so you can keep reading. Exports cover the whole library, or
the current view from the library's **Export results**, in JSON, CSV, XML,
EPUB, PDF, Markdown, or plain text.

EPUB and PDF files are built whole on the server, so each holds at most 500
entries and 100 MB of articles, highlights, and images. For more, export a
narrower view (a tag, a search, unread only) or use one of the text formats,
which have no limit.

## Settings and plans

![Settings](../images/web/settings.png)

**Settings** covers:
- your profile, password, and two-factor authentication;
- **Reading & library**: typography, the translation language, and the library
  layout;
- **Listening**, including the daily briefing;
- **Usage metrics**: whether your instance's administrator may count your
  listening and reading (never what you read; see
  [product metrics](../operations/metrics.md));
- **Highlights export** templates;
- **Subscriptions**, **Newsletters**, and your private **feed** of saved
  articles;
- **API access** and **Site credentials** for publications you log in to.

![Connecting a phone with a QR code](../images/web/connect-phone.png)

**Settings → API access** creates tokens for apps. After you create one, scan
its QR code with your phone's camera to connect the Android or iOS app in one
step. Revoke a token there to disconnect whatever uses it.

**Settings → Private feed** gives a feed reader your saved articles as Atom or
RSS. Choose **Create token**, then copy the feed address: like an API token,
it is shown only once. If you lose it, **Rotate token** shows a new address
and the old one stops working; **Revoke** turns the feed off.

**Plans** shows your plan and the Studio credits left this period; see
[Plans and credits](studio.md#plans-and-credits).

## Keyboard shortcuts

Press <kbd>?</kbd> anywhere to see every shortcut. If you use speech input or
tend to press keys by accident, turn them off: clear **Use single-key keyboard
shortcuts** under **Settings → Reading & library** and press **Save
preferences**. Keys typed into a field are never taken as shortcuts.

| Where | Keys |
| --- | --- |
| Anywhere | <kbd>/</kbd> search; <kbd>g</kbd> then <kbd>u</kbd>, <kbd>s</kbd>, <kbd>a</kbd>, <kbd>l</kbd>, <kbd>n</kbd>, or <kbd>t</kbd> goes to Unread, Starred, Archive, All entries, Annotated, or Untagged |
| Library | <kbd>j</kbd> and <kbd>k</kbd> move between articles; <kbd>o</kbd> or <kbd>Enter</kbd> opens one; <kbd>s</kbd> stars; <kbd>e</kbd> archives; <kbd>v</kbd> opens the original |
| Reader | <kbd>j</kbd> and <kbd>k</kbd> scroll; <kbd>s</kbd> stars; <kbd>e</kbd> archives; <kbd>r</kbd> fetches again; <kbd>v</kbd> opens the original; <kbd>n</kbd> and <kbd>p</kbd> step through the list you came from; <kbd>b</kbd> goes back |

## On a phone's browser

| Library | Reader |
| --- | --- |
| ![The library on a phone's browser](../images/web/mobile-library.png) | ![The reader on a phone's browser](../images/web/mobile-reader.png) |

On a narrow screen, the sidebar becomes a bar at the bottom. Install Wallaby
from your browser's menu (**Add to Home screen** or **Install app**) to save
from the **Share** menu. The installed app opens offline, but saved articles
are not kept offline in the browser; use the [phone apps](mobile-apps.md) for
that.
