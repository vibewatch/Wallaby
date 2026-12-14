package com.vibewatch.wallaby.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.RecordVoiceOver
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.core.speech.NarrationState
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.narrationSpeeds

/**
 * The natural voice's controls, over the bottom of the article: the sentence being read with the
 * spoken word highlighted, paragraph skipping, voice, and speed.
 */
@Composable
fun ListenPanel(
    state: NarrationState,
    onToggle: () -> Unit,
    onPrevious: () -> Unit,
    onNext: () -> Unit,
    onVoice: (NarrationVoice) -> Unit,
    onSpeed: (Float) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp).navigationBarsPadding().padding(bottom = 12.dp).testTag("listen-panel"),
        shape = RoundedCornerShape(24.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shadowElevation = 10.dp,
    ) {
        Column(Modifier.padding(start = 18.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(statusLine(state), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f).testTag("listen-status"))
                IconButton(onClick = onClose) { Icon(Icons.Rounded.Close, "Stop listening") }
            }
            SpokenText(state)
            Row(verticalAlignment = Alignment.CenterVertically) {
                VoicePicker(state.voice, onVoice)
                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onPrevious, enabled = state.paragraph > 0) { Icon(Icons.Rounded.SkipPrevious, "Previous paragraph") }
                        FilledIconButton(onClick = onToggle, modifier = Modifier.size(52.dp)) {
                            when (state.status) {
                                NarrationStatus.Preparing -> CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp, color = MaterialTheme.colorScheme.onPrimary)
                                NarrationStatus.Playing -> Icon(Icons.Rounded.Pause, "Pause")
                                else -> Icon(Icons.Rounded.PlayArrow, "Play")
                            }
                        }
                        IconButton(onClick = onNext, enabled = state.paragraph + 1 < state.paragraphCount) { Icon(Icons.Rounded.SkipNext, "Next paragraph") }
                    }
                }
                val next = narrationSpeeds[(narrationSpeeds.indexOf(state.speed) + 1) % narrationSpeeds.size]
                TextButton(onClick = { onSpeed(next) }, modifier = Modifier.semantics { contentDescription = "Speed ${speedLabel(state.speed)}" }) {
                    Text(speedLabel(state.speed), style = MaterialTheme.typography.titleSmall)
                }
            }
        }
    }
}

@Composable
private fun SpokenText(state: NarrationState) {
    val message = state.message
    if (message != null) {
        Text(message, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(end = 10.dp).testTag("listen-message"))
        return
    }
    val sentence = state.sentence ?: return
    if (state.text.isEmpty()) return
    val start = sentence.first.coerceIn(0, state.text.length)
    val end = (sentence.last + 1).coerceIn(start, state.text.length)
    val highlight = MaterialTheme.colorScheme.primaryContainer
    val text = buildAnnotatedString {
        append(state.text.substring(start, end))
        val word = state.word
        if (word != null && word.first >= start && word.last < end) {
            addStyle(SpanStyle(background = highlight, color = MaterialTheme.colorScheme.onPrimaryContainer), word.first - start, word.last + 1 - start)
        }
    }
    Column(Modifier.heightIn(max = 120.dp).verticalScroll(rememberScrollState()).padding(end = 10.dp)) {
        Text(
            text,
            style = MaterialTheme.typography.bodyLarge,
            fontFamily = FontFamily.Serif,
            modifier = Modifier.testTag("listen-sentence").semantics {
                state.word?.let { contentDescription = "Speaking: ${state.text.substring(it.first, it.last + 1)}" }
            },
        )
    }
}

@Composable
private fun VoicePicker(voice: NarrationVoice, onVoice: (NarrationVoice) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = "Voice ${voice.label}" }) {
            Icon(Icons.Rounded.RecordVoiceOver, null, Modifier.size(18.dp))
            Text(" ${voice.label}", style = MaterialTheme.typography.titleSmall)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            NarrationVoice.entries.forEach { option ->
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(option.label, color = if (option == voice) MaterialTheme.colorScheme.primary else Color.Unspecified)
                            Text(option.accent, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    },
                    onClick = { open = false; onVoice(option) },
                )
            }
        }
    }
}

private fun statusLine(state: NarrationState): String = when (state.status) {
    NarrationStatus.Preparing -> if (state.paragraphCount == 0) "Preparing the voice…" else "Preparing paragraph ${state.paragraph + 1} of ${state.paragraphCount}…"
    NarrationStatus.Finished -> "Finished reading"
    NarrationStatus.Failed -> "Natural voice"
    else -> if (state.paragraphCount > 0) "Paragraph ${state.paragraph + 1} of ${state.paragraphCount}" else "Natural voice"
}

private fun speedLabel(speed: Float): String = if (speed % 1f == 0f) "${speed.toInt()}×" else "$speed×"
