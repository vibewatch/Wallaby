package com.vibewatch.wallaby.ui

import com.vibewatch.wallaby.data.Entry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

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

    @Test fun `follows the dark theme`() {
        assertTrue(readerDocument(entry, dark = true).contains("color-scheme: dark"))
    }
}
