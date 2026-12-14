package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Annotation
import com.vibewatch.wallaby.core.api.AnnotationAnchor
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ArticleTextTest {
    private val texts = listOf("Tides rise and fall.", "The Moon pulls the ocean; the ocean rises.", "Sailors knew.")

    @Test fun placesHighlightsAndTranslationsOnTheirParagraphs() {
        val annotations = listOf(
            Annotation("a1", "e1", "why", "the ocean", listOf(AnnotationAnchor(1, 26, 35))),
            // The instance sends a highlight without a note with an empty one.
            Annotation("a2", "e1", "", "rise", listOf(AnnotationAnchor(0, 6, 10), AnnotationAnchor(9, 0, 3))),
        )
        val paragraphs = ArticleText.paragraphs(texts, annotations, listOf("潮起潮落。", "月亮牵引海洋。", "水手们知道。"))
        assertEquals(listOf(Highlight("a2", 6 until 10, null)), paragraphs[0].highlights)
        assertEquals("the ocean", texts[1].substring(paragraphs[1].highlights.single().range))
        assertEquals("月亮牵引海洋。", paragraphs[1].translation)
        // A translation that doesn't line up with the paragraphs is not shown at all.
        assertNull(ArticleText.paragraphs(texts, translation = listOf("only one"))[0].translation)
    }

    @Test fun quotesASelectionWithContextAcrossParagraphs() {
        val selection = ArticleText.selection(texts, 1, 3 until 10)!!
        assertEquals("Moon p", selection.quote)
        assertEquals("Tides rise and fall.\nThe ", selection.prefix)
        assertEquals("ulls the ocean; the ocean rises.", selection.suffix)
        assertEquals(32, ArticleText.selection(texts, 2, 0 until 7)!!.prefix.length.coerceAtMost(32))
        // Repeated words get context that tells them apart.
        val second = ArticleText.selection(texts, 1, 30 until 35)!!
        assertEquals("ocean", second.quote)
        assertEquals("ocean; the ", second.prefix.takeLast(11))
        assertNull(ArticleText.selection(texts, 0, 5 until 6))
    }

    @Test fun findsTheSentenceBeingRead() {
        assertEquals("The Moon pulls the ocean;", ArticleText.findableSentence(texts[1], 0 until 25))
        val long = "word ".repeat(30).trim()
        assertEquals(true, ArticleText.findableSentence(long, long.indices)!!.length <= 80)
        assertNull(ArticleText.findableSentence(texts[0], null))
    }
}
