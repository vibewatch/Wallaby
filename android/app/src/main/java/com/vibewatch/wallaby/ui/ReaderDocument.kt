package com.vibewatch.wallaby.ui

import com.vibewatch.wallaby.data.Entry

/**
 * The reading view's document. Saved HTML is already sanitized by the server;
 * this policy is a second boundary, and the WebView also runs without
 * JavaScript. Only images and media may load, from anywhere, as they do in the
 * web reader.
 */
fun readerDocument(entry: Entry, dark: Boolean): String {
    val (background, text, muted, accent) = if (dark) listOf("#181816", "#e9e6dc", "#b9b5a8", "#e8876b") else listOf("#f5f4ed", "#22211d", "#5c5a52", "#b74e32")
    val byline = listOfNotNull(entry.domain, if (entry.readingTime > 0) "${entry.readingTime} min read" else null).joinToString(" · ")
    return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'">
        <style>
          :root { color-scheme: ${if (dark) "dark" else "light"}; }
          body { margin: 0; padding: 20px 20px 64px; background: $background; color: $text; font: 18px/1.7 Georgia, "Noto Serif", serif; overflow-wrap: break-word; }
          header { margin-bottom: 24px; font-family: system-ui, sans-serif; }
          header p { margin: 0 0 8px; color: $accent; font-size: 13px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
          h1.title { margin: 0; font: 600 28px/1.25 system-ui, sans-serif; letter-spacing: -.01em; }
          img, video, iframe, figure { max-width: 100%; height: auto; }
          figure { margin: 24px 0; } figcaption { color: $muted; font-size: 14px; }
          pre, code { font-family: ui-monospace, monospace; font-size: 14px; } pre { overflow-x: auto; padding: 12px; background: rgba(127,127,127,.12); border-radius: 6px; }
          blockquote { margin: 20px 0; padding-left: 16px; border-left: 3px solid $accent; color: $muted; }
          a { color: $accent; } table { display: block; overflow-x: auto; border-collapse: collapse; }
          p.snapshot { margin: 14px 0 0; color: $muted; font: 13px/1.5 system-ui, sans-serif; }
        </style></head><body>
        <header><p>${escape(byline)}</p><h1 class="title">${escape(entry.title)}</h1>${snapshotNotice(entry)}</header>
        <article>${entry.content.orEmpty()}</article>
        </body></html>
    """.trimIndent()
}

/** Says the article was read from the Internet Archive, and when it was captured, as the web reader does. */
private fun snapshotNotice(entry: Entry): String {
    val snapshot = entry.snapshot ?: return ""
    val date = snapshot.capturedAt?.take(10)?.let { " of $it" }.orEmpty()
    return "<p class=\"snapshot\">The site would not serve this page to Wallaby, so it was saved from the Internet Archive's copy$date. " +
        "<a href=\"${escape(snapshot.url)}\">View the snapshot</a></p>"
}

private fun escape(value: String): String = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
