package com.vibewatch.wallaby.speech

import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The phone's audio output: paragraphs play out on one track, which is let go when nothing plays. */
@RunWith(AndroidJUnit4::class)
class AudioTrackPlayerTest {
    private val rate = 24_000
    private fun silence(ms: Int) = FloatArray(rate * ms / 1000)

    // Paragraphs far shorter than the track's buffer (a heading) play out too.
    @Test fun playsParagraphAfterParagraphOnOneTrack() = runBlocking {
        val player = AudioTrackPlayer()
        val positions = mutableListOf<Long>()
        withTimeout(10_000) {
            player.play(silence(300), rate, { true }) { positions += it }
            player.play(silence(300), rate, { true }) { positions += it }
        }
        assertEquals(1, player.tracksMade)
        // Each paragraph reports its own position, ending at its length.
        assertEquals(300L, positions.last())
        assertTrue(positions.all { it in 0..300 })
        // Paused between paragraphs, the next one plays once resumed.
        player.pause()
        val next = async { player.play(silence(300), rate, { true }) {} }
        delay(200)
        assertTrue(!next.isCompleted)
        player.resume()
        withTimeout(10_000) { next.await() }
        assertEquals(1, player.tracksMade)
        player.idle()
        withTimeout(10_000) { player.play(silence(100), rate, { false }) {} }
        assertEquals(2, player.tracksMade)
        player.release()
    }

    @Test fun aParagraphCutShortLetsTheTrackGo() = runBlocking {
        val player = AudioTrackPlayer()
        val playing = async { runCatching { player.play(silence(5_000), rate, { true }) {} } }
        delay(300)
        player.idle()
        assertTrue(withTimeout(5_000) { playing.await() }.isFailure)
        withTimeout(10_000) { player.play(silence(100), rate, { true }) {} }
        assertEquals(2, player.tracksMade)
        player.release()
    }

    // Skipped (the next paragraph starts while the one before still plays), the track goes on
    // with the next paragraph: the cut-short one's cleanup must not take it away.
    @Test fun aSkippedParagraphLeavesTheTrackToTheNext() = runBlocking {
        val player = AudioTrackPlayer()
        val skipped = async(Dispatchers.Default) { player.play(silence(5_000), rate, { true }) {} }
        delay(300)
        skipped.cancel()
        var last = -1L
        withTimeout(10_000) { player.play(silence(300), rate, { true }) { last = it } }
        skipped.join()
        assertEquals(300L, last)
        assertEquals(1, player.tracksMade)
        player.release()
    }
}
