package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.StateFlow
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BorderColor
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.TextParagraph

/**
 * The article as plain paragraphs, drawn natively: select words to highlight them, read a
 * translation under each paragraph, and follow the voice word by word. The web view stays the
 * main reader; this one needs no JavaScript to know what was selected.
 */
@Composable
fun ArticleTextView(
    paragraphs: List<TextParagraph>,
    style: ReaderStyle,
    /** The paragraph being read aloud, if this article is. */
    reading: Int?,
    /** The word being spoken ([com.vibewatch.wallaby.core.speech.Narrator.words]); only the paragraph read redraws as it moves. */
    words: StateFlow<IntRange?>,
    list: LazyListState,
    following: Boolean,
    onHighlight: (paragraph: Int, range: IntRange) -> Unit,
    modifier: Modifier = Modifier,
) {
    var selection by remember { mutableStateOf<Pair<Int, TextRange>?>(null) }
    LaunchedEffect(reading, following) { if (following && reading != null && reading in paragraphs.indices) list.animateScrollToItem(reading) }
    Box(modifier.fillMaxSize()) {
        LazyColumn(
            state = list,
            contentPadding = PaddingValues(start = 22.dp, end = 22.dp, top = 12.dp, bottom = 200.dp),
            verticalArrangement = Arrangement.spacedBy((style.fontSize * 0.9).dp),
            modifier = Modifier.fillMaxSize().testTag("article-text"),
        ) {
            items(paragraphs, key = { it.index }) { paragraph ->
                val current = paragraph.index == reading
                Column(
                    Modifier.fillMaxWidth()
                        .background(if (current) MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f) else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(10.dp))
                        .padding(if (current) 6.dp else 0.dp),
                ) {
                    SelectableParagraph(
                        paragraph = paragraph,
                        style = style,
                        word = if (current) words.collectAsStateWithLifecycle() else null,
                        onSelection = { range -> selection = if (range.collapsed) selection?.takeIf { it.first != paragraph.index } else paragraph.index to range },
                    )
                    paragraph.translation?.let {
                        Text(it, style = MaterialTheme.typography.bodyLarge.copy(fontSize = (style.fontSize - 1).sp, lineHeight = (style.lineHeight).em), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
        }
        selection?.let { (index, range) ->
            ExtendedFloatingActionButton(
                onClick = { onHighlight(index, range.min until range.max); selection = null },
                icon = { Icon(Icons.Rounded.BorderColor, null) },
                text = { Text(stringResource(R.string.reader_highlight)) },
                // At the top, clear of the action pill and the listen panel along the bottom.
                modifier = Modifier.align(Alignment.TopEnd).padding(16.dp).testTag("highlight"),
            )
        }
    }
}

@Composable
private fun SelectableParagraph(paragraph: TextParagraph, style: ReaderStyle, word: State<IntRange?>?, onSelection: (TextRange) -> Unit) {
    var value by remember(paragraph.text) { mutableStateOf(TextFieldValue(paragraph.text)) }
    val mark = MaterialTheme.colorScheme.tertiaryContainer
    val spoken = MaterialTheme.colorScheme.primary.copy(alpha = 0.3f)
    val styled = remember(paragraph, mark) {
        VisualTransformation { text ->
            val annotated = buildAnnotatedString {
                append(text.text)
                paragraph.highlights.forEach { highlight ->
                    val start = highlight.range.first.coerceIn(0, text.length)
                    val end = (highlight.range.last + 1).coerceIn(start, text.length)
                    if (end > start) addStyle(SpanStyle(background = mark), start, end)
                }
            }
            TransformedText(annotated, OffsetMapping.Identity)
        }
    }
    // The spoken word is drawn behind the text from its laid-out position: as it moves a few times a
    // second only this paragraph is redrawn, never styled or laid out again.
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    // Read-only: the field is here for its native text selection, which reports the selected range.
    BasicTextField(
        value = value,
        onValueChange = { changed ->
            value = TextFieldValue(paragraph.text, changed.selection)
            onSelection(changed.selection)
        },
        readOnly = true,
        visualTransformation = styled,
        onTextLayout = { layout = it },
        textStyle = MaterialTheme.typography.bodyLarge.copy(
            fontSize = style.fontSize.sp,
            lineHeight = style.lineHeight.em,
            letterSpacing = style.letterSpacing.em,
            fontFamily = if (style.serif) FontFamily.Serif else FontFamily.SansSerif,
            color = MaterialTheme.colorScheme.onBackground,
        ),
        cursorBrush = SolidColor(androidx.compose.ui.graphics.Color.Transparent),
        modifier = Modifier.fillMaxWidth().drawBehind {
            val range = word?.value ?: return@drawBehind
            val laid = layout ?: return@drawBehind
            val length = laid.layoutInput.text.length
            if (range.first < 0 || range.last >= length) return@drawBehind
            drawPath(laid.getPathForRange(range.first, range.last + 1), spoken)
        },
    )
}
