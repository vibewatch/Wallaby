package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.Snapshot
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.Test

class ReaderDocumentTest {
    private val entry = Entry("e1", "https://example.com/a", "A <b>bold</b> title", null, "example.com", 4, null,
        archived = false, starred = false, tags = emptyList(), readingProgress = 0.0, extractionFailed = false,
        createdAt = "", content = "<p>Body text</p>")

    @Test fun `escapes the title and allows no scripts`() {
        val html = readerDocument(entry, dark = false)
        assertTrue(html.contains("A &lt;b&gt;bold&lt;/b&gt; title"))
        assertTrue(html.contains("<p>Body text</p>"))
        assertTrue(html.contains("default-src 'none'"))
        assertFalse(html.contains("script-src"))
    }

    @Test fun `says when the article came from the Internet Archive`() {
        assertFalse(readerDocument(entry, dark = false).contains("Internet Archive"))
        val archived = entry.copy(snapshot = Snapshot("https://web.archive.org/web/20240302101500id_/https://example.com/a?x=1&y=\"2\"", "2024-03-02T10:15:00.000Z"))
        val html = readerDocument(archived, dark = false)
        assertTrue(html.contains("Internet Archive's copy of 2024-03-02"))
        assertTrue(html.contains("href=\"https://web.archive.org/web/20240302101500id_/https://example.com/a?x=1&amp;y=&quot;2&quot;\""))
    }

    @Test fun `follows the dark theme`() {
        assertTrue(readerDocument(entry, dark = true).contains("color-scheme: dark"))
    }

    @Test fun `shows the preview image unless the article already opens with it`() {
        val pictured = entry.copy(previewImage = "https://upload.example.org/thumb/1200px-Quokka.jpg")
        assertTrue(readerDocument(pictured, dark = false).contains("class=\"hero\""))
        val inline = pictured.copy(content = "<img src=\"https://upload.example.org/thumb/330px-Quokka.jpg\"><p>Body</p>")
        assertFalse(readerDocument(inline, dark = false).contains("class=\"hero\""))
    }
}
