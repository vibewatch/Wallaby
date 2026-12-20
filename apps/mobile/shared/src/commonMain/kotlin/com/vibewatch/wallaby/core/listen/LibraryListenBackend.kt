package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.api.Preferences
import com.vibewatch.wallaby.core.api.UsageEvent
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.core.speech.PlanSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Listening backed by the [Library]: plans and the queue from the instance or the offline copy,
 * positions and changes replayed later when offline. Usage events are sent in small batches and
 * dropped when they cannot be sent; they are only counts.
 */
class LibraryListenBackend(
    private val library: Library,
    private val scope: CoroutineScope,
    /** The reader's settings, for "archive when finished"; null when unknown. */
    private val preferences: suspend () -> Preferences?,
) : ListenBackend {
    private val pending = mutableListOf<UsageEvent>()

    override suspend fun plans(track: Track): PlanSource = when (track) {
        is Track.Article -> library.plans(track.entryId)
        is Track.Overview -> library.overviewPlans(track.artifactId)
    }

    override suspend fun queue() = library.queue()

    override suspend fun reached(track: Track.Article, paragraph: Int, paragraphCount: Int) {
        val fraction = if (paragraphCount > 0) paragraph.toDouble() / paragraphCount else null
        library.progress(track.entryId, fraction, paragraph.coerceAtMost(paragraphCount))
    }

    override suspend fun finished(track: Track) {
        val queue = library.queue()
        val queued = track.queueItemId?.let { id -> queue.firstOrNull { it.id == id } }
            ?: queue.firstOrNull { item ->
                when (track) {
                    is Track.Article -> item.entry?.id == track.entryId
                    is Track.Overview -> item.artifact?.id == track.artifactId
                }
            }
        queued?.let { library.dequeue(it) }
        if (track is Track.Article && preferences()?.autoArchiveListened == true) library.archive(track.entryId)
    }

    override fun usage(event: UsageEvent) {
        pending += event
        if (pending.size >= 10 || event.kind == "listen_completed") flush()
    }

    fun flush() {
        if (pending.isEmpty()) return
        val batch = pending.toList()
        pending.clear()
        scope.launch { runCatching { library.api.reportUsage(batch) } }
    }
}
