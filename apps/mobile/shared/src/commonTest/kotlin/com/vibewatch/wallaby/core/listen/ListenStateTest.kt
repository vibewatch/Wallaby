package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.QueueItem
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class ListenStateTest {
    private fun item(id: String) = QueueItem("q-$id", entry = Entry(id, "https://example.com/$id", title = id))
    private val queue = listOf(item("a"), item("b"), item("c"))

    private fun upNextAfter(id: String?, skipped: Set<String> = emptySet()): String? {
        val track = id?.let { Track.Article(it, it, null, null, null, "q-$it") }
        return (ListenState(track = track, queue = queue, skipped = skipped).upNext as? Track.Article)?.entryId
    }

    @Test
    fun upNextFollowsTheQueueOrderFromTheTrackPlaying() {
        assertEquals("b", upNextAfter("a"))
        assertEquals("c", upNextAfter("b"))
        assertNull(upNextAfter("c"))
    }

    @Test
    fun anArticleThatIsNotQueuedIsFollowedByTheStartOfTheQueue() {
        assertEquals("a", upNextAfter("elsewhere"))
        assertEquals("a", upNextAfter(null))
    }

    @Test
    fun skippedTracksArePassedOver() {
        assertEquals("c", upNextAfter("a", skipped = setOf("entry:b")))
    }
}
