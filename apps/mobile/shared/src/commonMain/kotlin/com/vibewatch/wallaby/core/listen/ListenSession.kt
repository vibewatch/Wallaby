package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.UsageEvent
import com.vibewatch.wallaby.core.speech.NarrationState
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.speech.Narrator
import com.vibewatch.wallaby.core.speech.PlanSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** Something to listen to: an article, or an audio overview (a two-voice conversation about saved articles). */
sealed class Track {
    abstract val key: String
    abstract val title: String
    abstract val subtitle: String
    abstract val imageUrl: String?
    /** The listen queue item it came from, if any. */
    abstract val queueItemId: String?

    data class Article(
        val entryId: String,
        override val title: String,
        val site: String? = null,
        override val imageUrl: String? = null,
        /** Where listening left off last time, on any device. */
        val resumeParagraph: Int? = null,
        override val queueItemId: String? = null,
    ) : Track() {
        override val key: String get() = "entry:$entryId"
        override val subtitle: String get() = site.orEmpty()
    }

    data class Overview(
        val artifactId: String,
        override val title: String,
        override val queueItemId: String? = null,
    ) : Track() {
        override val key: String get() = "overview:$artifactId"
        override val subtitle: String get() = "Audio overview"
        override val imageUrl: String? get() = null
    }

    companion object {
        fun of(item: QueueItem): Track? = item.entry?.let {
            Article(it.id, it.displayTitle, it.domain, it.previewImage, it.listenParagraph, item.id)
        } ?: item.artifact?.let { Overview(it.id, it.title ?: "Audio overview", item.id) }
    }
}

/** When to stop on its own, for listening in bed. */
sealed class SleepTimer {
    data object Off : SleepTimer()
    data class Minutes(val minutes: Int) : SleepTimer()
    data object EndOfParagraph : SleepTimer()
    data object EndOfArticle : SleepTimer()

    companion object {
        val choices = listOf(Minutes(15), Minutes(30), Minutes(45), Minutes(60), EndOfParagraph, EndOfArticle)
    }
}

data class ListenState(
    val track: Track? = null,
    val narration: NarrationState = NarrationState(),
    val queue: List<QueueItem> = emptyList(),
    val sleep: SleepTimer = SleepTimer.Off,
    /** When a timed sleep ends, on the session's clock. */
    val sleepEndsAt: Long? = null,
    /** A note for the reader, such as an article skipped because the voice doesn't speak its language. */
    val notice: String? = null,
    /** Tracks passed over this session because the voice cannot read them. */
    val skipped: Set<String> = emptySet(),
) {
    val active: Boolean get() = track != null && narration.status != NarrationStatus.Idle
    /** What plays when this track ends. */
    /** The queue item after the one playing (or the first, when what plays is not queued), skipping failures. */
    val upNext: Track? get() {
        val tracks = queue.mapNotNull(Track::of)
        val current = tracks.indexOfFirst { it.key == track?.key || (it.queueItemId != null && it.queueItemId == track?.queueItemId) }
        return tracks.drop(current + 1).firstOrNull { it.key !in skipped }
    }
}

/** Where the session reads plans and the queue from, and reports listening to: the instance, or the offline copy. */
interface ListenBackend {
    @Throws(Exception::class)
    suspend fun plans(track: Track): PlanSource
    @Throws(Exception::class)
    suspend fun queue(): List<QueueItem>
    /** The reader is at [paragraph] of [paragraphCount]; reported at most every minute, and on pausing or stopping. */
    @Throws(Exception::class)
    suspend fun reached(track: Track.Article, paragraph: Int, paragraphCount: Int)
    /** The track was heard to the end: take it off the queue, and archive the article if the reader asked for that. */
    @Throws(Exception::class)
    suspend fun finished(track: Track)
    fun usage(event: UsageEvent)
}

/**
 * The listening session both apps' media controls drive: one track at a time from the shared
 * listen queue, moving on to the next when one ends, with a sleep timer and the position reported
 * back so listening resumes anywhere. Android's media session and iOS's Now Playing sit on it.
 */
class ListenSession(
    private val scope: CoroutineScope,
    val narrator: Narrator,
    private val backend: ListenBackend,
    /** Milliseconds on a monotonic clock; the test scheduler's in tests. */
    private val now: () -> Long,
) {
    private val flow = MutableStateFlow(ListenState(narration = narrator.state))
    val states: StateFlow<ListenState> get() = flow
    val state: ListenState get() = flow.value

    private var sleepJob: Job? = null
    private var startJob: Job? = null
    private var generation = 0L
    private var lastReport = Long.MIN_VALUE
    private var reportedParagraph = -1
    private var playingSince: Long? = null
    private var listenedMs = 0L
    private var failedInARow = 0

    init {
        scope.launch { narrator.states.collect(::follow) }
    }

    /** Plays [track] from [from], or from where the reader left off. */
    fun play(track: Track, from: Int? = null) {
        failedInARow = 0
        start(track, from, notice = null)
    }

    /**
     * Plays [track]; [notice] is kept on screen (why the one before was skipped). A queued track that
     * can't be played (its text didn't load, say) is skipped for the next, a few in a row at most.
     */
    private fun start(track: Track, from: Int?, notice: String?) {
        val request = ++generation
        startJob?.cancel()
        narrator.stop()
        flushUsage()
        reportedParagraph = -1
        lastReport = Long.MIN_VALUE
        flow.update { it.copy(track = track, notice = notice) }
        startJob = scope.launch {
            val plans = try {
                backend.plans(track)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (request != generation) return@launch
                if (!skipFailed(track, error.message)) flow.update { it.copy(notice = error.message) }
                return@launch
            }
            if (request != generation) return@launch
            val start = from ?: (track as? Track.Article)?.resumeParagraph ?: 0
            narrator.open(plans, start)
            narrator.start(start)
            // What plays next, for the skip button and the lock screen's playlist.
            refreshQueue()
        }
    }

    /** Reloads the shared queue, after it changed here or on another device. */
    @Throws(Exception::class)
    suspend fun refreshQueue() {
        val items = try { backend.queue() } catch (cancelled: CancellationException) { throw cancelled } catch (error: Exception) { Diagnostics.warn("listen.queue_failed", error); return }
        flow.update { it.copy(queue = items) }
    }

    fun setQueue(items: List<QueueItem>) = flow.update { it.copy(queue = items) }

    /** Starts the queue from its first item, or from [item]. */
    fun playQueue(item: QueueItem? = null) {
        val first = item ?: state.queue.firstOrNull() ?: return
        Track.of(first)?.let { play(it) }
    }

    fun toggle() = narrator.toggle()
    fun pause() = narrator.pause()
    fun resume() = narrator.resume()
    fun nextParagraph() = narrator.next()
    fun previousParagraph() = narrator.previous()

    /** Skips to the next track in the queue. */
    fun skipTrack() {
        val next = state.upNext ?: return
        play(next)
    }

    /**
     * When [track] is queued and something follows it, moves on to that, saying why [track] was
     * skipped; false (nothing done) otherwise, or after [MAX_SKIPPED] failures in a row, so a lost
     * connection doesn't run through the whole queue.
     */
    private fun skipFailed(track: Track, reason: String?): Boolean {
        val queued = state.queue.any { it.id == track.queueItemId || Track.of(it)?.key == track.key }
        val next = state.upNext
        if (!queued || next == null || failedInARow >= MAX_SKIPPED) return false
        failedInARow += 1
        Diagnostics.warn("listen.skipped", detail = "in_a_row=$failedInARow")
        flow.update { it.copy(skipped = it.skipped + track.key) }
        start(next, null, notice = "Skipped “${track.title}”: ${reason?.trimEnd('.') ?: "it couldn’t be played"}.")
        return true
    }

    fun stop() {
        generation++
        startJob?.cancel()
        startJob = null
        report(force = true)
        flushUsage()
        cancelSleep()
        narrator.stop()
        flow.update { it.copy(track = null, sleep = SleepTimer.Off, sleepEndsAt = null) }
    }

    fun setSleepTimer(timer: SleepTimer) {
        cancelSleep()
        when (timer) {
            SleepTimer.Off -> flow.update { it.copy(sleep = SleepTimer.Off, sleepEndsAt = null) }
            SleepTimer.EndOfArticle -> flow.update { it.copy(sleep = timer, sleepEndsAt = null) }
            SleepTimer.EndOfParagraph -> {
                narrator.pauseAfterParagraph()
                flow.update { it.copy(sleep = timer, sleepEndsAt = null) }
            }
            is SleepTimer.Minutes -> {
                val length = timer.minutes * 60_000L
                flow.update { it.copy(sleep = timer, sleepEndsAt = now() + length) }
                sleepJob = scope.launch {
                    delay((length - FADE_MS).coerceAtLeast(0))
                    // Fade out over the last ten seconds, then pause.
                    val steps = 20
                    for (step in 1..steps) {
                        narrator.setVolume(1f - step.toFloat() / steps)
                        delay(FADE_MS / steps)
                    }
                    narrator.pause()
                    narrator.setVolume(1f)
                    flow.update { it.copy(sleep = SleepTimer.Off, sleepEndsAt = null) }
                }
            }
        }
    }

    /** Milliseconds until a timed sleep pauses, for the screen. */
    fun sleepRemaining(): Long? = state.sleepEndsAt?.let { (it - now()).coerceAtLeast(0) }

    fun release() {
        stop()
        narrator.release()
    }

    private fun cancelSleep() {
        sleepJob?.cancel()
        sleepJob = null
        narrator.setVolume(1f)
    }

    private fun follow(narration: NarrationState) {
        val before = state.narration
        flow.update { it.copy(narration = narration) }
        val track = state.track ?: return

        if (narration.status == NarrationStatus.Playing && playingSince == null) playingSince = now()
        if (narration.status != NarrationStatus.Playing && before.status == NarrationStatus.Playing) {
            playingSince?.let { listenedMs += now() - it }
            playingSince = null
        }

        if (narration.paragraph != before.paragraph || narration.status != before.status) {
            val settled = narration.status == NarrationStatus.Paused || narration.status == NarrationStatus.Idle
            report(force = settled)
        }
        if (state.sleep == SleepTimer.EndOfParagraph && narration.status == NarrationStatus.Paused && before.status != NarrationStatus.Paused) {
            flow.update { it.copy(sleep = SleepTimer.Off) }
        }

        if (narration.status == NarrationStatus.Playing) failedInARow = 0
        if (narration.status == NarrationStatus.Failed && before.status != NarrationStatus.Failed) Diagnostics.warn("listen.narration_failed", detail = narration.errorCode ?: "unknown")
        when {
            narration.status == NarrationStatus.Finished && before.status != NarrationStatus.Finished -> finished(track)
            narration.status == NarrationStatus.Failed && before.status != NarrationStatus.Failed && narration.errorCode == "unsupported_language" && state.upNext != null -> {
                // A queued article in another language: say so and move on.
                val next = state.upNext!!
                play(next)
                flow.update { it.copy(skipped = it.skipped + track.key, notice = "Skipped “${track.title}”: the natural voice speaks English and Chinese.") }
            }
            // A queued article that fails part of the way (its speech didn't load): on to the next.
            narration.status == NarrationStatus.Failed && before.status != NarrationStatus.Failed -> skipFailed(track, narration.message?.trimEnd('.'))
        }
    }

    private fun finished(track: Track) {
        val stopHere = state.sleep == SleepTimer.EndOfArticle
        if (track is Track.Article && state.narration.paragraphCount > 0) report(force = true, paragraph = state.narration.paragraphCount)
        backend.usage(UsageEvent("listen_completed", (track as? Track.Article)?.entryId))
        flushUsage()
        val next = state.upNext
        scope.launch {
            try { backend.finished(track) } catch (cancelled: CancellationException) { throw cancelled } catch (error: Exception) { Diagnostics.warn("listen.finish_failed", error) }
            flow.update { current -> current.copy(queue = current.queue.filterNot { it.id == track.queueItemId || Track.of(it)?.key == track.key }) }
            refreshQueue()
        }
        if (stopHere) {
            flow.update { it.copy(sleep = SleepTimer.Off) }
            return
        }
        if (next != null) start(next, null, notice = null)
    }

    private fun report(force: Boolean, paragraph: Int = state.narration.paragraph) {
        val track = state.track as? Track.Article ?: return
        val count = state.narration.paragraphCount
        if (count <= 0 || paragraph == reportedParagraph) return
        val at = now()
        if (!force && lastReport != Long.MIN_VALUE && at - lastReport < REPORT_EVERY_MS) return
        lastReport = at
        reportedParagraph = paragraph
        scope.launch {
            try { backend.reached(track, paragraph, count) } catch (cancelled: CancellationException) { throw cancelled } catch (error: Exception) { Diagnostics.warn("listen.position_failed", error) }
        }
    }

    private fun flushUsage() {
        playingSince?.let { listenedMs += now() - it; playingSince = now() }
        val seconds = listenedMs / 1000
        if (seconds > 0) {
            backend.usage(UsageEvent("listen_seconds", (state.track as? Track.Article)?.entryId, seconds.toDouble()))
            listenedMs -= seconds * 1000
        }
    }

    companion object {
        /**
         * How often the position goes to the instance while playing: each report wakes the radio for
         * a few seconds, and pausing, stopping and finishing report at once anyway.
         */
        const val REPORT_EVERY_MS = 60_000L
        const val FADE_MS = 10_000L
        /** Queued tracks skipped one after another because they failed, before stopping to say so. */
        const val MAX_SKIPPED = 3
    }
}
