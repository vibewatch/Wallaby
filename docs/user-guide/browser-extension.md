# Using the browser companion

The companion saves the page you are reading, or any link, to your Wallaby
library from Chrome (116 and newer) or Firefox (142 and newer). Installing it
is covered in [its README](../../apps/extension/README.md#build-and-install).

## Connect it once

![The companion's settings, connected to an instance](../images/extension/options.png)

1. In Wallaby, open **Settings → API access** and create a token for this
   browser. It is shown only once.
2. Open the companion's settings, and enter your instance's address and the
   token.
3. Allow access to your instance when the browser asks, then choose
   **Connect your library**.
4. Pin the Wallaby toolbar icon.

The token stays in this browser's local extension storage and is not synced
to your other browsers. **Disconnect this browser** removes it, together with
the access you granted; revoke the token in Wallaby too.

## Save a page

| Before saving | After saving |
| --- | --- |
| ![The popup on an article, with tags](../images/extension/popup.png) | ![The popup once the article is saved](../images/extension/popup-saved.png) |

Click the toolbar icon, or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd>,
on an article.
- The popup says whether you already saved the page.
- Edit the title, add tags (<kbd>Enter</kbd> or a comma adds one, with
  suggestions from your library), and mark it as a favorite or already read.
- **Save article** saves it. Afterwards you can update it, open it in the
  reader, or remove it.

**Save content from this page** sends the readable part of the page from your
browser instead of having your instance fetch it. Use it for articles you are
signed in to read, or pages your instance can't reach. Your cookies are never
sent, and only save content you are allowed to keep.

On a YouTube video, **Save article** also reads the video's captions in your
browser, in your browser's language when the video has them, and sends them, so
Wallaby saves the transcript even when YouTube won't show it to your instance.

To save without opening the popup, right-click a page or a link and choose
**Save page to Wallaby** or **Save link to Wallaby**. The toolbar badge shows
the result. Saving this way never overwrites an article you already saved.

## When saving does not work

- If your instance couldn't fetch or read the article, it keeps the address and
  marks the article as incomplete. Open it in the reader to fetch it again, or
  save it with **Save content from this page**.
- If a save times out, reopen the popup to see whether it completed before
  trying again.
- If your instance can't be reached, or answers that it is busy or briefly
  down, the save waits in the browser (up to 50 pages) and is sent again when
  the browser starts, every 15 minutes, and after your next save goes through.
  The popup shows how many pages are waiting. A page your instance refuses
  when it is retried is dropped, with a short "Couldn't save" note in the
  popup; so is a page it still answers with an error after 8 tries or a week,
  and the other pages are sent meanwhile. Content captured with **Save content from this page** is kept for the
  retry only when the page is small; a larger page is retried by its address.
  Disconnecting the browser, or connecting it to another instance, forgets
  the waiting pages.
- Error messages end with the request's id, such as `(request 5d0c6f3e-…)`.
  Quote it when reporting a problem: your instance's logs carry the same id.

## Privacy

- Opening the popup sends the page's address to your instance, to check
  whether you saved it. Nothing else is sent until you save.
- The companion runs nothing on the pages you visit until you save one, loads
  no remote code, and has no analytics.
- It talks only to the instance you connected.
