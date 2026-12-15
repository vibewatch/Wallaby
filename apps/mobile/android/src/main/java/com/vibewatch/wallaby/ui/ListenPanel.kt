package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.StateFlow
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
import androidx.compose.material.icons.rounded.Bedtime
import androidx.compose.material.icons.rounded.BedtimeOff
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.RecordVoiceOver
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.material.icons.rounded.Subject
import androidx.compose.material.icons.rounded.Upcoming
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.listen.ListenState
import com.vibewatch.wallaby.core.listen.SleepTimer
import com.vibewatch.wallaby.core.speech.NarrationState
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.narrationSpeeds
import kotlinx.coroutines.delay

/**
 * The natural voice's controls, over the bottom of the article: the sentence being read with the
 * spoken word highlighted, paragraph skipping, the next item in the listen queue, a sleep timer,
 * voice, and speed.
 */
@Composable
fun ListenPanel(
    /** Read here rather than by the caller, so only the panel is composed again as sentences change. */
    states: State<ListenState>,
    session: ListenSession,
    onVoice: (NarrationVoice) -> Unit,
    onSpeed: (Float) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    onFollow: (() -> Unit)? = null,
) {
    // The sentence moves every few seconds while reading; only [SpokenText] shows it, so the rest of
    // the panel is composed again for a new paragraph or control, not for each sentence.
    val state by remember(states) { derivedStateOf { states.value.withoutSentence() } }
    val narration = state.narration
    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp).navigationBarsPadding().padding(bottom = 12.dp).testTag("listen-panel"),
        shape = RoundedCornerShape(24.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shadowElevation = 10.dp,
    ) {
        Column(Modifier.padding(start = 18.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Announced to screen readers when it changes (a paragraph, not every word).
                Text(
                    statusLine(narration),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).testTag("listen-status").semantics { liveRegion = LiveRegionMode.Polite },
                )
                if (onFollow != null) IconButton(onClick = onFollow) { Icon(Icons.Rounded.Subject, stringResource(R.string.listen_back_to_position)) }
                SleepButton(state, session)
                IconButton(onClick = onClose) { Icon(Icons.Rounded.Close, stringResource(R.string.listen_stop)) }
            }
            state.notice?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            SpokenText(states, session.narrator.words)
            Row(verticalAlignment = Alignment.CenterVertically) {
                VoicePicker(narration.currentVoice, NarrationVoice.forLanguage(narration.language), onVoice)
                Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = session::previousParagraph, enabled = narration.paragraph > 0) { Icon(Icons.Rounded.SkipPrevious, stringResource(R.string.listen_previous_paragraph)) }
                        PlayButton(narration.status, session::toggle)
                        IconButton(onClick = session::nextParagraph, enabled = narration.paragraph + 1 < narration.paragraphCount) { Icon(Icons.Rounded.SkipNext, stringResource(R.string.listen_next_paragraph)) }
                        state.upNext?.let { next -> IconButton(onClick = session::skipTrack) { Icon(Icons.Rounded.Upcoming, stringResource(R.string.listen_skip_to, next.title)) } }
                    }
                }
                val next = narrationSpeeds[(narrationSpeeds.indexOf(narration.speed) + 1) % narrationSpeeds.size]
                val speedDescription = stringResource(R.string.listen_speed, speedLabel(narration.speed))
                TextButton(onClick = { onSpeed(next) }, modifier = Modifier.semantics { contentDescription = speedDescription }) {
                    Text(speedLabel(narration.speed), style = MaterialTheme.typography.titleSmall)
                }
            }
        }
    }
}

/** A slim player above the library and queue while something is being listened to. */
@Composable
fun MiniPlayer(session: ListenSession, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val states = session.states.collectAsStateWithLifecycle()
    // It shows the paragraph, not the sentence: composed again as paragraphs change, not sentences.
    val state by remember(states) { derivedStateOf { states.value.withoutSentence() } }
    val track = state.track ?: return
    val narration = state.narration
    Surface(
        onClick = onOpen,
        modifier = modifier.fillMaxWidth().testTag("mini-player"),
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        tonalElevation = 3.dp,
    ) {
        Column {
            if (narration.paragraphCount > 0) {
                LinearProgressIndicator(progress = { (narration.paragraph + 1f) / narration.paragraphCount }, modifier = Modifier.fillMaxWidth(), drawStopIndicator = {})
            }
            Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(track.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(statusLine(narration), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                }
                PlayButton(narration.status, session::toggle, small = true)
                state.upNext?.let { IconButton(onClick = session::skipTrack) { Icon(Icons.Rounded.Upcoming, stringResource(R.string.listen_skip_to, it.title)) } }
                IconButton(onClick = session::stop) { Icon(Icons.Rounded.Close, stringResource(R.string.listen_stop)) }
            }
        }
    }
}

@Composable
private fun PlayButton(status: NarrationStatus, onToggle: () -> Unit, small: Boolean = false) {
    FilledIconButton(onClick = onToggle, modifier = Modifier.size(if (small) 44.dp else 52.dp)) {
        when (status) {
            NarrationStatus.Preparing -> CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp, color = MaterialTheme.colorScheme.onPrimary)
            NarrationStatus.Playing -> Icon(Icons.Rounded.Pause, stringResource(R.string.listen_pause))
            else -> Icon(Icons.Rounded.PlayArrow, stringResource(R.string.listen_play))
        }
    }
}

@Composable
private fun SleepButton(state: ListenState, session: ListenSession) {
    var open by remember { mutableStateOf(false) }
    var remaining by remember { mutableLongStateOf(0L) }
    LaunchedEffect(state.sleepEndsAt) {
        // It shows whole minutes, so it wakes once a minute, as the minute changes.
        while (state.sleepEndsAt != null) {
            remaining = session.sleepRemaining() ?: 0
            // Never sooner than a second: at zero, the timer's own fade may still be finishing.
            delay((remaining % 60_000 + 1).coerceAtLeast(1_000))
        }
    }
    Box {
        val on = state.sleep != SleepTimer.Off
        val label = when (val sleep = state.sleep) {
            SleepTimer.Off -> stringResource(R.string.listen_sleep_timer)
            is SleepTimer.Minutes -> stringResource(R.string.listen_sleep_timer_minutes_left, remaining / 60_000 + 1)
            SleepTimer.EndOfParagraph -> stringResource(R.string.listen_sleep_timer_end_of_paragraph)
            SleepTimer.EndOfArticle -> stringResource(R.string.listen_sleep_timer_end_of_article)
        }
        if (on && state.sleep is SleepTimer.Minutes) {
            TextButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = label }) {
                Icon(Icons.Rounded.Bedtime, null, Modifier.size(18.dp))
                Text(" ${remaining / 60_000}:${(remaining / 1000 % 60).toString().padStart(2, '0')}", style = MaterialTheme.typography.labelLarge)
            }
        } else {
            IconButton(onClick = { open = true }) { Icon(if (on) Icons.Rounded.Bedtime else Icons.Rounded.BedtimeOff, label, tint = if (on) MaterialTheme.colorScheme.primary else Color.Unspecified) }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            SleepTimer.choices.forEach { choice ->
                DropdownMenuItem(text = { Text(sleepLabel(choice)) }, onClick = { open = false; session.setSleepTimer(choice) })
            }
            if (on) DropdownMenuItem(text = { Text(stringResource(R.string.listen_sleep_turn_off)) }, onClick = { open = false; session.setSleepTimer(SleepTimer.Off) })
        }
    }
}

@Composable
private fun sleepLabel(timer: SleepTimer) = when (timer) {
    SleepTimer.Off -> stringResource(R.string.listen_sleep_off)
    is SleepTimer.Minutes -> pluralStringResource(R.plurals.listen_sleep_minutes, timer.minutes, timer.minutes)
    SleepTimer.EndOfParagraph -> stringResource(R.string.listen_sleep_end_of_paragraph)
    SleepTimer.EndOfArticle -> stringResource(R.string.listen_sleep_end_of_article)
}

@Composable
private fun SpokenText(states: State<ListenState>, words: StateFlow<IntRange?>) {
    val state = states.value.narration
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
    val shown = remember(state.text, start, end) { state.text.substring(start, end) }
    // The word is drawn behind the sentence from where it was laid out, and read only while drawing:
    // as the voice moves from word to word this text is redrawn, not composed or laid out again.
    val word = words.collectAsStateWithLifecycle()
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    Column(Modifier.heightIn(max = 120.dp).verticalScroll(rememberScrollState()).padding(end = 10.dp)) {
        // The sentence as a whole for screen readers; the moving word would be read out constantly.
        Text(
            shown,
            style = MaterialTheme.typography.bodyLarge,
            fontFamily = FontFamily.Serif,
            onTextLayout = { layout = it },
            modifier = Modifier.testTag("listen-sentence").drawBehind {
                val range = word.value ?: return@drawBehind
                val laid = layout ?: return@drawBehind
                if (range.first < start || range.last >= end || laid.layoutInput.text.length != end - start) return@drawBehind
                drawPath(laid.getPathForRange(range.first - start, range.last + 1 - start), highlight)
            },
        )
    }
}

@Composable
private fun VoicePicker(voice: NarrationVoice, options: List<NarrationVoice>, onVoice: (NarrationVoice) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        val voiceDescription = stringResource(R.string.listen_voice, voice.label)
        TextButton(onClick = { open = true }, modifier = Modifier.semantics { contentDescription = voiceDescription }) {
            Icon(Icons.Rounded.RecordVoiceOver, null, Modifier.size(18.dp))
            Text(" ${voice.label}", style = MaterialTheme.typography.titleSmall)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            // The voices for the language being read (English or Chinese).
            options.forEach { option ->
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

/** The session as the controls show it: everything but the sentence being read. */
private fun ListenState.withoutSentence(): ListenState = if (narration.sentence == null) this else copy(narration = narration.copy(sentence = null))

@Composable
fun statusLine(state: NarrationState): String = when (state.status) {
    NarrationStatus.Preparing -> if (state.download != null) stringResource(R.string.listen_downloading_chinese_voice, (state.download!! * 100).toInt()) else if (state.paragraphCount == 0) stringResource(R.string.listen_preparing_voice) else stringResource(R.string.listen_preparing_paragraph, state.paragraph + 1, state.paragraphCount)
    NarrationStatus.Finished -> stringResource(R.string.listen_finished)
    NarrationStatus.Failed -> stringResource(R.string.listen_natural_voice)
    NarrationStatus.Paused -> if (state.paragraphCount > 0) stringResource(R.string.listen_paused_paragraph, state.paragraph + 1, state.paragraphCount) else stringResource(R.string.listen_paused)
    else -> if (state.paragraphCount > 0) stringResource(R.string.listen_paragraph, state.paragraph + 1, state.paragraphCount) else stringResource(R.string.listen_natural_voice)
}

private fun speedLabel(speed: Float): String = if (speed % 1f == 0f) "${speed.toInt()}×" else "$speed×"
