package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Entry

/**
 * The images in an article's HTML, and the article with kept copies put in their place, so it reads
 * with its pictures offline. Copies go in as `data:` URIs, which the reader's sandbox already allows,
 * so the web views need no file access.
 */
object ArticleImages {
    private val img = Regex("""<img\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val src = Regex("""\ssrc\s*=\s*("([^"]*)"|'([^']*)')""", RegexOption.IGNORE_CASE)
    private val responsive = Regex("""\s(srcset|sizes)\s*=\s*("[^"]*"|'[^']*')""", RegexOption.IGNORE_CASE)

    /** The addresses of the article's images, in order, once each; the preview first when the reader shows it. */
    fun sources(entry: Entry): List<String> {
        val inBody = img.findAll(entry.content.orEmpty()).mapNotNull { tag -> source(tag.value) }
        val hero = entry.previewImage?.takeIf { showsHero(entry) }
        return (listOfNotNull(hero) + inBody).filter { it.startsWith("http://") || it.startsWith("https://") || it.startsWith("/") }.distinct().toList()
    }

    /** [entry] with the images in [kept] (address to `data:` URI) in place of their addresses. */
    fun inline(entry: Entry, kept: Map<String, String>): Entry {
        if (kept.isEmpty()) return entry
        val content = entry.content?.let { html ->
            img.replace(html) { tag ->
                val address = source(tag.value)
                val copy = address?.let { kept[it] } ?: return@replace tag.value
                // Without the network, the other sizes in srcset would only break the picture.
                responsive.replace(tag.value, "").replace(src) { " src=\"$copy\"" }
            }
        }
        val preview = entry.previewImage?.takeIf { showsHero(entry) }?.let { kept[it] } ?: entry.previewImage
        // The hero is decided from the original addresses; once inlined it no longer matches the body.
        return entry.copy(content = content, previewImage = preview)
    }

    private fun source(tag: String): String? = src.find(tag)?.let { it.groupValues[2].ifEmpty { it.groupValues[3] } }?.let(::unescape)?.trim()?.takeIf { it.isNotEmpty() }

    private fun unescape(value: String) = value.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">")
}
