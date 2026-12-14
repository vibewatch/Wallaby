package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Annotation

/** One readable paragraph for the text view: its highlights and, in parallel mode, its translation. */
data class TextParagraph(
    val index: Int,
    val text: String,
    val highlights: List<Highlight> = emptyList(),
    val translation: String? = null,
)

data class Highlight(val annotationId: String, val range: IntRange, val note: String?)

/**
 * A selection to highlight, as the API takes it: the words, and a little text either side to tell
 * repeats apart. [paragraph], [start], and [end] place it in the text, to draw it before the
 * instance has seen it.
 */
data class QuoteSelection(val quote: String, val prefix: String, val suffix: String, val paragraph: Int = 0, val start: Int = 0, val end: Int = 0)

/**
 * The article as plain paragraphs (the instance's split, the one the voice and highlights use),
 * for the apps' text view: highlighting with native selection, reading along word by word, and
 * reading a translation paragraph by paragraph.
 */
object ArticleText {
    const val CONTEXT = 32

    fun paragraphs(texts: List<String>, annotations: List<Annotation> = emptyList(), translation: List<String>? = null): List<TextParagraph> {
        val byParagraph = annotations.flatMap { annotation ->
            annotation.anchors.map { anchor -> anchor.paragraph to Highlight(annotation.id, anchor.start until anchor.end, annotation.note) }
        }.groupBy({ it.first }, { it.second })
        return texts.mapIndexed { index, text ->
            val highlights = byParagraph[index].orEmpty()
                .map { it.copy(range = it.range.first.coerceIn(0, text.length) until it.range.last.plus(1).coerceIn(0, text.length)) }
                .filter { !it.range.isEmpty() }
                .sortedBy { it.range.first }
            TextParagraph(index, text, highlights, translation?.getOrNull(index)?.takeIf { translation.size == texts.size })
        }
    }

    /**
     * The quote for a selection of [range] in paragraph [index]; context runs across paragraph
     * breaks as the article's text does. Null for an empty or whitespace-only selection.
     */
    fun selection(texts: List<String>, index: Int, range: IntRange): QuoteSelection? {
        val text = texts.getOrNull(index) ?: return null
        val start = range.first.coerceIn(0, text.length)
        val end = (range.last + 1).coerceIn(start, text.length)
        val raw = text.substring(start, end)
        val quote = raw.trim()
        if (quote.isEmpty()) return null
        val quoteStart = start + raw.indexOf(quote.first())
        val quoteEnd = quoteStart + quote.length
        val before = (texts.take(index).joinToString("\n") + (if (index > 0) "\n" else "") + text.substring(0, quoteStart)).takeLast(CONTEXT)
        val after = (text.substring(quoteEnd) + (if (index < texts.lastIndex) "\n" else "") + texts.drop(index + 1).joinToString("\n")).take(CONTEXT)
        return QuoteSelection(quote, before, after, index, quoteStart, quoteEnd)
    }

    /** The sentence-sized piece to find in the page, so the reader can scroll to and mark it without JavaScript. */
    fun findableSentence(text: String, sentence: IntRange?): String? {
        val range = sentence ?: return null
        val piece = text.substring(range.first.coerceIn(0, text.length), (range.last + 1).coerceIn(0, text.length)).trim()
        if (piece.length < 4) return null
        // Long sentences are found by their opening words: inline markup and line breaks later on can break a match.
        return piece.take(80).let { if (piece.length > 80) it.substringBeforeLast(' ') else it }
    }
}
