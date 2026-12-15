package com.vibewatch.wallaby.core.widget

import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.json
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.listen.ListenState
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.speech.NarrationStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.math.roundToInt

/** What was played last and how far, kept so the widget can carry on after the app was closed. */
@Serializable
data class LastListen(
    val key: String,
    val title: String,
    val subtitle: String = "",
    val entryId: String? = null,
    val artifactId: String? = null,
    val queueItemId: String? = null,
    val paragraph: Int = 0,
    val paragraphCount: Int = 0,
) {
    val finished: Boolean get() = paragraphCount > 0 && paragraph >= paragraphCount

    fun track(): Track? = when {
        entryId != null -> Track.Article(entryId, title, subtitle.ifBlank { null }, resumeParagraph = paragraph, queueItemId = queueItemId)
        artifactId != null -> Track.Overview(artifactId, title, queueItemId)
        else -> null
    }

    companion object {
        fun of(track: Track, paragraph: Int, paragraphCount: Int) = LastListen(
            key = track.key, title = track.title, subtitle = track.subtitle,
            entryId = (track as? Track.Article)?.entryId, artifactId = (track as? Track.Overview)?.artifactId,
            queueItemId = track.queueItemId, paragraph = paragraph, paragraphCount = paragraphCount,
        )
    }
}

/**
 * What the Continue listening widget shows, made on the phone from what it keeps offline: the widget
 * itself reads nothing else and sends no requests. iOS hands it to its widget extension as JSON.
 */
@Serializable
data class ListenWidget(
    val connected: Boolean,
    /** What plays when the button is pressed, or a message when nothing can. */
    val title: String,
    /** The site or "Audio overview", and how far it has been heard. */
    val detail: String = "",
    /** How much of it has been heard, 0 to 1. */
    val progress: Double = 0.0,
    val playing: Boolean = false,
    val canPlay: Boolean = false,
    /** How many more are in the listen queue. */
    val queue: String = "",
    /** Today's briefing, when there is one to mention. */
    val briefing: String? = null,
) {
    /** Every field but a missing briefing is written, for Swift's `Codable` on the other side. */
    fun toJson(): String = widgetJson.encodeToString(serializer(), this)

    companion object {
        fun fromJson(text: String): ListenWidget = json.decodeFromString(serializer(), text)
    }
}

private val widgetJson = Json { encodeDefaults = true; explicitNulls = false }

/** A track to start and the paragraph to start it from. */
data class WidgetStart(val track: Track, val from: Int?)

object ListenWidgets {
    val disconnected = ListenWidget(connected = false, title = "Open Wallaby to connect")

    /** What the button starts when nothing is playing: the last track if unfinished, otherwise the queue's first. */
    fun upNext(last: LastListen?, queue: List<QueueItem>): WidgetStart? {
        if (last != null && !last.finished) last.track()?.let { return WidgetStart(it, last.paragraph) }
        val first = queue.mapNotNull(Track::of).firstOrNull { it.key != last?.key } ?: return null
        return WidgetStart(first, null)
    }

    /**
     * The widget for the session's [state] (null before it has started), the [last] track heard, the
     * kept [queue], and the latest [briefing]; [today] is the reader's local date, `YYYY-MM-DD`.
     */
    fun of(state: ListenState?, last: LastListen?, queue: List<QueueItem>, briefing: Briefing?, today: String): ListenWidget {
        val narration = state?.narration
        val current = state?.track?.takeIf { narration?.status != NarrationStatus.Finished }
        val playing = current != null && (narration?.status == NarrationStatus.Playing || narration?.status == NarrationStatus.Preparing)
        val (track, paragraph, count) = when {
            current != null -> Triple(current, narration!!.paragraph, narration.paragraphCount)
            else -> upNext(last, queue)?.let { start ->
                if (start.track.key == last?.key) Triple(start.track, last.paragraph, last.paragraphCount) else Triple(start.track, 0, 0)
            } ?: Triple(null, 0, 0)
        }
        val others = queue.mapNotNull(Track::of).count { it.key != track?.key }
        val queueLine = when (others) {
            0 -> "Nothing else in your queue"
            1 -> "1 more in your queue"
            else -> "$others more in your queue"
        }
        if (track == null) {
            return ListenWidget(connected = true, title = "Nothing to listen to", detail = "Add articles to your listen queue", briefing = briefingLine(briefing, today))
        }
        val progress = if (count > 0) (paragraph.toDouble() / count).coerceIn(0.0, 1.0) else 0.0
        val heard = if (progress > 0) "${(progress * 100).roundToInt()}% heard" else null
        return ListenWidget(
            connected = true,
            title = track.title.ifBlank { "Untitled" },
            detail = listOfNotNull(track.subtitle.removePrefix("www.").takeIf { it.isNotBlank() }, heard).joinToString(" · "),
            progress = progress,
            playing = playing,
            canPlay = true,
            queue = queueLine,
            briefing = briefingLine(briefing, today),
        )
    }

    /** Today's briefing in a few words, or null when there is none to mention. */
    fun briefingLine(briefing: Briefing?, today: String): String? {
        if (briefing == null) return null
        if (briefing.date != today) return "Today’s briefing isn’t ready yet"
        return when (briefing.status) {
            "queued", "running" -> "Today’s briefing is being made"
            "ready" -> if (briefing.minutes > 0) "Today’s briefing is ready · ${briefing.minutes} min" else "Today’s briefing is ready"
            "skipped" -> if (briefing.reason == "no_new_articles") "No briefing today: nothing new" else "No briefing today"
            "failed" -> "Today’s briefing couldn’t be made"
            else -> null
        }
    }
}

/**
 * Keeps the widget up to date with listening: remembers what plays and how far in the offline
 * store, and calls [changed] with the widget whenever what it shows changes. [today] is the
 * reader's local date, `YYYY-MM-DD`.
 */
class ListenWidgetFeed(
    private val scope: CoroutineScope,
    private val session: ListenSession,
    private val store: OfflineStore,
    private val today: () -> String,
    private val changed: (ListenWidget) -> Unit,
) {
    private var shown: ListenWidget? = null
    private var remembered: LastListen? = null

    init {
        scope.launch {
            session.states
                .map { state ->
                    val narration = state.narration
                    // Heard to the end: the last paragraph's index is one short of done.
                    val heard = if (narration.status == NarrationStatus.Finished) narration.paragraphCount else narration.paragraph
                    state.track?.let { LastListen.of(it, heard, narration.paragraphCount) } to state
                }
                // While playing, the widget and what's remembered move on in steps of a twentieth (and on
                // pausing, stopping or another track), not on every paragraph: each update wakes the widget.
                .distinctUntilChanged { a, b ->
                    a.first?.key == b.first?.key && step(a.first) == step(b.first) &&
                        a.second.narration.status == b.second.narration.status && a.second.queue == b.second.queue
                }
                .collect { (last, _) ->
                    if (last != null && last.paragraphCount > 0 && last != remembered) store.putLastListen(last)
                    if (last != null) remembered = last
                    refresh()
                }
        }
    }

    private fun step(last: LastListen?): Int = last?.takeIf { it.paragraphCount > 0 }?.let { it.paragraph * STEPS / it.paragraphCount } ?: -1

    /** The widget as it should look now. */
    fun snapshot(): ListenWidget {
        val state = session.state
        val queue = state.queue.ifEmpty { store.queue().orEmpty() }
        return ListenWidgets.of(state, store.lastListen(), queue, store.briefing(), today())
    }

    /** Shows the widget again, after the kept queue or briefing changed. */
    fun refresh() {
        val widget = snapshot()
        if (widget == shown) return
        shown = widget
        changed(widget)
    }

    private companion object {
        const val STEPS = 20
    }

    /** The widget's button: pauses, resumes, or starts what is up next. */
    fun toggle() {
        val state = session.state
        val status = state.narration.status
        when {
            state.track != null && (status == NarrationStatus.Playing || status == NarrationStatus.Preparing) -> session.pause()
            state.track != null && status == NarrationStatus.Paused -> session.resume()
            else -> ListenWidgets.upNext(store.lastListen(), state.queue.ifEmpty { store.queue().orEmpty() })?.let { session.play(it.track, it.from) }
        }
    }
}
