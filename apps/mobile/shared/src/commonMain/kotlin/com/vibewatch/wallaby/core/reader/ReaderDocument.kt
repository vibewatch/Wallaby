package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Entry
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** A background tint some readers with dyslexia or visual stress find easier than white or black. */
enum class ReaderTint(val label: String, val light: String?, val dark: String?) {
    None("None", null, null),
    Cream("Cream", "#fbf3d9", "#221f17"),
    Blue("Blue", "#e3edf7", "#151b24"),
    Green("Green", "#e6f1e1", "#161f17"),
}

/** How articles are set in the reader: chosen on the phone and kept on it. */
data class ReaderStyle(
    val fontSize: Int = 18,
    val serif: Boolean = true,
    val lineHeight: Float = 1.7f,
    /** Extra space between letters, in em; wider spacing helps some readers with dyslexia. */
    val letterSpacing: Float = 0f,
    val tint: ReaderTint = ReaderTint.None,
) {
    companion object {
        val sizes = 15..32
        val lineHeights = listOf(1.5f, 1.7f, 1.9f, 2.2f)
        val letterSpacings = listOf(0f, 0.04f, 0.08f, 0.12f)
    }
}

/**
 * The reading view's document. Saved HTML is already sanitized by the server;
 * this policy is a second boundary, and the WebView also runs without
 * JavaScript. Only images and media may load, from anywhere, as they do in the
 * web reader.
 */
fun readerDocument(entry: Entry, dark: Boolean, style: ReaderStyle = ReaderStyle()): String {
    val palette = if (dark) {
        Palette(background = "#161513", text = "#e9e4d8", muted = "#aaa496", accent = "#ee9a7c", rule = "#34322d", code = "rgba(255,255,255,.06)", chip = "#2f4733", chipText = "#dce8da")
    } else {
        Palette(background = "#f7f4ec", text = "#26241f", muted = "#6b665b", accent = "#b74e32", rule = "#e3ded1", code = "rgba(60,40,20,.06)", chip = "#dce8da", chipText = "#17301c")
    }
    val background = (if (dark) style.tint.dark else style.tint.light) ?: palette.background
    val body = if (style.serif) "Georgia, \"Noto Serif\", \"Source Serif\", serif" else "system-ui, \"Roboto\", sans-serif"
    val meta = listOfNotNull(
        entry.authors.takeIf { it.isNotEmpty() }?.joinToString(", ")?.let { "By ${escape(it)}" },
        published(entry.publishedAt),
        entry.lengthLabel,
    ).joinToString("<span class=\"dot\">·</span>")
    val hero = heroImage(entry)
    val tags = entry.tags.joinToString("") { "<span class=\"tag\">#${escape(it)}</span>" }
    return """
        <!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'">
        <style>
          :root { color-scheme: ${if (dark) "dark" else "light"}; }
          html { -webkit-text-size-adjust: 100%; }
          body { margin: 0; padding: 8px 22px 96px; background: $background; color: ${palette.text};
                 font: ${style.fontSize}px/${style.lineHeight} $body; overflow-wrap: break-word; -webkit-font-smoothing: antialiased;
                 letter-spacing: ${style.letterSpacing}em; word-spacing: ${style.letterSpacing * 2}em; }
          main { max-width: 680px; margin: 0 auto; }
          header { margin: 8px 0 28px; font-family: system-ui, sans-serif; }
          .source { display: inline-block; margin: 0 0 14px; color: ${palette.accent}; font-size: 12px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
          h1.title { margin: 0 0 14px; font: 700 ${style.fontSize + 12}px/1.18 Georgia, "Noto Serif", serif; letter-spacing: -.015em; }
          .meta { margin: 0; color: ${palette.muted}; font-size: 14px; line-height: 1.5; }
          .dot { margin: 0 .45em; opacity: .7; }
          .transcript-time { margin: 0 0 .2em; font: 600 13px system-ui, sans-serif; font-variant-numeric: tabular-nums; }
          .transcript-time a { text-decoration: none; }
          .video-link, .transcript-note { margin: 0 0 1.2em; font: 15px system-ui, sans-serif; }
          .tags { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 6px; }
          .tag { padding: 3px 10px; border-radius: 99px; background: ${palette.chip}; color: ${palette.chipText}; font-size: 12px; font-weight: 600; }
          .hero { margin: 8px 0 26px; } .hero img { display: block; width: 100%; max-height: 300px; object-fit: cover; border-radius: 18px; }
          hr.lead { border: 0; height: 1px; background: ${palette.rule}; margin: 0 0 28px; }
          article > :first-child { margin-top: 0; }
          p { margin: 0 0 1.1em; }
          h2, h3, h4 { font-family: system-ui, sans-serif; line-height: 1.3; margin: 1.8em 0 .6em; letter-spacing: -.01em; }
          h2 { font-size: 1.3em; } h3 { font-size: 1.12em; }
          img, video, iframe, figure { max-width: 100%; height: auto; }
          img { border-radius: 10px; }
          figure { margin: 28px 0; } figcaption { margin-top: 8px; color: ${palette.muted}; font: 13px/1.5 system-ui, sans-serif; }
          pre, code { font-family: ui-monospace, "JetBrains Mono", monospace; font-size: .8em; }
          code { padding: .1em .35em; border-radius: 5px; background: ${palette.code}; }
          pre { overflow-x: auto; padding: 14px 16px; background: ${palette.code}; border-radius: 12px; line-height: 1.5; } pre code { padding: 0; background: none; }
          blockquote { margin: 1.6em 0; padding: .2em 0 .2em 18px; border-left: 3px solid ${palette.accent}; color: ${palette.muted}; font-style: italic; }
          ul, ol { padding-left: 1.3em; } li { margin: .35em 0; }
          a { color: ${palette.accent}; text-decoration-thickness: 1px; text-underline-offset: 3px; }
          hr { border: 0; height: 1px; background: ${palette.rule}; margin: 2em 0; }
          table { display: block; overflow-x: auto; border-collapse: collapse; font-size: .85em; } td, th { padding: 6px 10px; border-bottom: 1px solid ${palette.rule}; }
          p.snapshot { margin: 16px 0 0; padding: 12px 14px; border-radius: 12px; background: ${palette.code}; color: ${palette.muted}; font: 13px/1.5 system-ui, sans-serif; }
          mark.wallaby-highlight { background: ${if (dark) "rgba(238,190,90,.32)" else "rgba(250,204,92,.55)"}; color: inherit; border-radius: 3px; padding: 0 1px; }
          [data-paragraph] { scroll-margin-top: 30vh; }
          .end { margin: 48px 0 0; text-align: center; color: ${palette.muted}; font: 13px system-ui, sans-serif; letter-spacing: .3em; }
        </style></head><body><main>
        ${hero}
        <header>
          ${entry.domain?.let { "<p class=\"source\">${escape(it.removePrefix("www."))}</p>" }.orEmpty()}
          <h1 class="title">${escape(entry.displayTitle)}</h1>
          ${if (meta.isNotEmpty()) "<p class=\"meta\">$meta</p>" else ""}
          ${if (tags.isNotEmpty()) "<div class=\"tags\">$tags</div>" else ""}
          ${snapshotNotice(entry)}
        </header>
        <hr class="lead">
        <article>${entry.content.orEmpty()}</article>
        <p class="end">· · ·</p>
        </main></body></html>
    """.trimIndent()
}

private data class Palette(val background: String, val text: String, val muted: String, val accent: String, val rule: String, val code: String, val chip: String, val chipText: String)

/** The preview image above the title, unless the article already opens with it. */
private fun heroImage(entry: Entry): String {
    val image = entry.previewImage?.takeIf { showsHero(entry) } ?: return ""
    return "<figure class=\"hero\"><img src=\"${escape(image)}\" alt=\"\"></figure>"
}

/** Whether the reader shows the preview image above the article: when there is one and the article doesn't open with it. */
internal fun showsHero(entry: Entry): Boolean {
    val image = entry.previewImage?.takeIf { it.isNotBlank() } ?: return false
    // A kept copy (ArticleImages) was only put in when the article didn't already show it.
    if (image.startsWith("data:")) return true
    // Image services size copies by prefix ("330px-Quokka.jpg"), so compare the name without it.
    val file = image.substringAfterLast('/').substringBefore('?').replace(Regex("""^\d+px-"""), "")
    return !(file.isNotEmpty() && entry.content.orEmpty().contains(file))
}

private val months = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

/** "Oct 15, 2001", in the phone's time zone. */
@OptIn(ExperimentalTime::class)
internal fun published(value: String?, zone: TimeZone = TimeZone.currentSystemDefault()): String? = value?.let {
    runCatching {
        val date = Instant.parse(it).toLocalDateTime(zone).date
        "${months[date.month.ordinal]} ${date.day}, ${date.year}"
    }.getOrNull()
}

/** Says the article was read from the Internet Archive, and when it was captured, as the web reader does. */
private fun snapshotNotice(entry: Entry): String {
    val snapshot = entry.snapshot ?: return ""
    val date = snapshot.capturedAt?.take(10)?.let { " of $it" }.orEmpty()
    return "<p class=\"snapshot\">Wallaby could not get this page from its site, so it was saved from the Internet Archive's copy$date. " +
        "<a href=\"${escape(snapshot.url)}\">View the snapshot</a></p>"
}

private fun escape(value: String): String = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
