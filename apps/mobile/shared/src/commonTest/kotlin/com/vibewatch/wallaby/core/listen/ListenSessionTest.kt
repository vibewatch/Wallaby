package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.api.Artifact
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.OverviewSpeech
import com.vibewatch.wallaby.core.api.OverviewTurn
import com.vibewatch.wallaby.core.api.OverviewVoices
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.UsageEvent
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.Narrator
import com.vibewatch.wallaby.core.speech.PcmPlayer
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.PlannedChunk
import com.vibewatch.wallaby.core.speech.PlannedParagraph
import com.vibewatch.wallaby.core.speech.PlannedWord
import com.vibewatch.wallaby.core.speech.SpeechModel
import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import com.vibewatch.wallaby.core.speech.Synthesis
import com.vibewatch.wallaby.core.speech.VOICE_MODEL
import com.vibewatch.wallaby.core.speech.Voice
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ListenSessionTest {
    private fun paragraph(i: Int, voice: Voice? = null): PlannedParagraph {
        val text = "Word $i."
        return PlannedParagraph(i, text, listOf(PlannedChunk(0, text.length, listOf(longArrayOf(0, 10, 11, 0)), true,
            listOf(PlannedWord(0, 4, 1, 1, -1), PlannedWord(5, text.length, 2, 2, -1)), listOf(1, 2))), voice)
    }

    private fun pages(total: Int) = PlanSource { voice, from ->
        SpeechPlanPage(VOICE_MODEL, Voice(voice, NarrationVoice.of(voice).ordinal), 24_000, total, from, (from until minOf(total, from + 4)).map { paragraph(it) })
    }

    private val model = SpeechModel { ids, voice, _ -> Synthesis(FloatArray(ids.size * 2_400) { voice.toFloat() }, FloatArray(ids.size) { 4f }) }

    /** Plays each paragraph in 400 ms of virtual time. */
    private class Player : PcmPlayer {
        val played = mutableListOf<Float>()
        val volumes = mutableListOf<Float>()
        var paused = false
        override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) {
            played += samples.firstOrNull() ?: -1f
            var at = 0L
            while (at < 400) {
                delay(50)
                if (!paused) at += 50
                onPosition(at)
            }
        }
        override fun pause() { paused = true }
        override fun resume() { paused = false }
        override fun setSpeed(speed: Float) = Unit
        override fun setVolume(volume: Float) { volumes += volume }
        override fun release() = Unit
    }

    private inner class Backend(var queue: MutableList<QueueItem>) : ListenBackend {
        val reached = mutableListOf<Pair<String, Int>>()
        val finished = mutableListOf<String>()
        val usage = mutableListOf<UsageEvent>()
        val sizes = mutableMapOf<String, Int>()
        val refused = mutableSetOf<String>()
        /** Articles whose speech can't be loaded (no connection to the instance, say). */
        val broken = mutableSetOf<String>()
        var load: (suspend (Track) -> PlanSource)? = null
        override suspend fun plans(track: Track): PlanSource = load?.invoke(track) ?: defaultPlans(track)
        fun defaultPlans(track: Track): PlanSource = when (track) {
            is Track.Article -> if (track.entryId in broken) throw WallabyException("The instance couldn’t be reached.", 0) else if (track.entryId in refused) PlanSource { _, _ -> throw WallabyException("Other language", 422, "unsupported_language") } else pages(sizes[track.entryId] ?: 2)
            is Track.Overview -> overviewPlans(OverviewSpeech(track.artifactId, VOICE_MODEL, 24_000, OverviewVoices(Voice("af_heart", 0), Voice("bm_fable", 3)),
                listOf(OverviewTurn(0, "host", Voice("af_heart", 0), paragraph(0)), OverviewTurn(1, "guest", Voice("bm_fable", 3), paragraph(1)))))
        }
        override suspend fun queue() = queue.toList()
        override suspend fun reached(track: Track.Article, paragraph: Int, paragraphCount: Int) { reached += track.entryId to paragraph }
        override suspend fun finished(track: Track) {
            finished += track.key
            queue.removeAll { it.id == track.queueItemId }
        }
        override fun usage(event: UsageEvent) { usage += event }
    }

    private fun item(id: String, entry: String) = QueueItem(id, entry = Entry(entry, "https://example.com/$entry", title = entry))

    private fun TestScope.session(backend: Backend, player: Player = Player()): ListenSession {
        val narrator = Narrator(backgroundScope, PlanSource { _, _ -> error("unused") }, { model }, player, compute = StandardTestDispatcher(testScheduler))
        return ListenSession(backgroundScope, narrator, backend) { testScheduler.currentTime }
    }

    @Test fun stoppingCancelsAPendingStartEvenWhenLoadingIgnoresCancellation() = runTest {
        val ready = CompletableDeferred<Unit>()
        val backend = Backend(mutableListOf()).apply {
            load = { withContext(NonCancellable) { ready.await(); pages(2) } }
        }
        val player = Player()
        val session = session(backend, player)
        session.play(Track.Article("a", "A"))
        runCurrent()
        session.stop()
        ready.complete(Unit)
        runCurrent()
        assertNull(session.state.track)
        assertEquals(NarrationStatus.Idle, session.state.narration.status)
        assertTrue(player.played.isEmpty())
    }

    @Test fun stoppingCancelsTheRetainedLoadJob() = runTest {
        val waiting = CompletableDeferred<Unit>()
        val cancelled = CompletableDeferred<Unit>()
        val backend = Backend(mutableListOf()).apply {
            load = {
                try { waiting.await(); pages(2) } finally { cancelled.complete(Unit) }
            }
        }
        val session = session(backend)
        session.play(Track.Article("a", "A"))
        runCurrent()
        session.stop()
        runCurrent()
        assertTrue(cancelled.isCompleted)
    }

    @Test fun restartingTheSameTrackRejectsTheEarlierPlans() = runTest {
        val ready = CompletableDeferred<Unit>()
        var loads = 0
        val backend = Backend(mutableListOf()).apply {
            load = {
                if (++loads == 1) withContext(NonCancellable) { ready.await(); pages(1) }
                else pages(100)
            }
        }
        val session = session(backend)
        val track = Track.Article("a", "A")
        session.play(track)
        runCurrent()
        session.play(track, from = 4)
        runCurrent()
        ready.complete(Unit)
        runCurrent()
        assertEquals(4, session.state.narration.paragraph)
        assertEquals(100, session.state.narration.paragraphCount)
        session.release()
    }

    @Test fun aLateStartCannotReplaceTheNewTrackOrSkipItOnFailure() = runTest {
        for (fail in listOf(false, true)) {
            val ready = CompletableDeferred<Unit>()
            val backend = Backend(mutableListOf(item("q1", "a"), item("q2", "b"), item("q3", "c"))).apply {
                sizes["b"] = 100
                load = { track ->
                    if (track.key == "entry:a") withContext(NonCancellable) {
                        ready.await()
                        if (fail) error("obsolete")
                        pages(1)
                    } else defaultPlans(track)
                }
            }
            val player = Player()
            val session = session(backend, player)
            session.refreshQueue()
            session.playQueue()
            runCurrent()
            session.play(Track.Article("b", "B", queueItemId = "q2"))
            runCurrent()
            ready.complete(Unit)
            runCurrent()
            assertEquals("entry:b", session.state.track?.key)
            assertNull(session.state.notice)
            assertEquals(100, session.state.narration.paragraphCount)
            session.release()
        }
    }

    @Test fun playsTheQueueOneArticleAfterAnother() = runTest {
        val backend = Backend(mutableListOf(item("q1", "a"), item("q2", "b"), item("q3", "c")))
        val session = session(backend)
        session.refreshQueue()
        session.playQueue()
        advanceTimeBy(30_000)
        assertEquals(listOf("entry:a", "entry:b", "entry:c"), backend.finished)
        assertEquals(emptyList(), session.state.queue)
        assertEquals(NarrationStatus.Finished, session.state.narration.status)
        // Each article's end is reported, so the progress bar fills on every device.
        assertTrue(("c" to 2) in backend.reached)
        assertEquals(3, backend.usage.count { it.kind == "listen_completed" })
    }

    @Test fun resumesWhereTheReaderLeftOffAndReportsAtMostEveryMinute() = runTest {
        val backend = Backend(mutableListOf())
        backend.sizes["a"] = 1_000
        val session = session(backend)
        session.play(Track.Article("a", "A", resumeParagraph = 12))
        advanceTimeBy(1_000)
        assertEquals("a" to 12, backend.reached.first())
        advanceTimeBy(150_000)
        // 151 s at 400 ms a paragraph is ~375 paragraphs' worth, but only a report a minute.
        assertTrue(backend.reached.size in 3..4, "reports: ${backend.reached}")
        session.pause()
        runCurrent()
        assertEquals(session.state.narration.paragraph, backend.reached.last().second)
    }

    @Test fun stopsAtTheEndOfTheArticleInsteadOfMovingOn() = runTest {
        val backend = Backend(mutableListOf(item("q1", "a"), item("q2", "b")))
        val session = session(backend)
        session.refreshQueue()
        session.playQueue()
        runCurrent()
        session.setSleepTimer(SleepTimer.EndOfArticle)
        advanceTimeBy(30_000)
        assertEquals(listOf("entry:a"), backend.finished)
        assertEquals("a", (session.state.track as Track.Article).entryId)
        assertEquals(SleepTimer.Off, session.state.sleep)
    }

    @Test fun pausesAfterTheParagraphBeingRead() = runTest {
        val backend = Backend(mutableListOf())
        backend.sizes["a"] = 5
        val session = session(backend)
        session.play(Track.Article("a", "A"))
        advanceTimeBy(500)
        session.setSleepTimer(SleepTimer.EndOfParagraph)
        advanceTimeBy(5_000)
        assertEquals(NarrationStatus.Paused, session.state.narration.status)
        assertEquals(2, session.state.narration.paragraph)
        session.toggle()
        advanceTimeBy(100)
        assertEquals(NarrationStatus.Playing, session.state.narration.status)
    }

    @Test fun fadesOutAndPausesWhenTheTimerRunsOut() = runTest {
        val backend = Backend(mutableListOf())
        backend.sizes["a"] = 1_000
        val player = Player()
        val session = session(backend, player)
        session.play(Track.Article("a", "A"))
        runCurrent()
        session.setSleepTimer(SleepTimer.Minutes(1))
        assertEquals(60_000, session.sleepRemaining())
        advanceTimeBy(49_000)
        assertEquals(NarrationStatus.Playing, session.state.narration.status)
        assertTrue(player.volumes.none { it < 1f })
        advanceTimeBy(5_000)
        assertTrue(player.volumes.any { it in 0.3f..0.7f })
        advanceTimeBy(6_100)
        assertEquals(NarrationStatus.Paused, session.state.narration.status)
        assertEquals(1f, player.volumes.last())
        assertEquals(SleepTimer.Off, session.state.sleep)
        assertNull(session.sleepRemaining())
        session.stop()
    }

    @Test fun skipsQueuedArticlesTheVoiceCannotRead() = runTest {
        val backend = Backend(mutableListOf(item("q1", "fr"), item("q2", "en")))
        backend.refused += "fr"
        val session = session(backend)
        session.refreshQueue()
        session.playQueue()
        advanceTimeBy(30_000)
        assertEquals("Skipped “fr”: the natural voice speaks English and Chinese.", session.state.notice)
        assertTrue("entry:en" in backend.finished)
    }

    @Test fun skipsAQueuedArticleThatCannotBePlayedAndStopsAfterAFewInARow() = runTest {
        val backend = Backend(mutableListOf(item("q1", "a"), item("q2", "gone"), item("q3", "c")))
        backend.broken += "gone"
        val session = session(backend)
        session.refreshQueue()
        session.playQueue()
        advanceTimeBy(30_000)
        assertEquals(listOf("entry:a", "entry:c"), backend.finished)
        assertEquals("Skipped “gone”: The instance couldn’t be reached.", session.state.notice)

        // With every article failing (the connection is gone), it stops instead of running through the queue.
        val all = Backend(MutableList(6) { item("q$it", "x$it") })
        all.broken += (0 until 6).map { "x$it" }
        val failing = session(all)
        failing.refreshQueue()
        failing.playQueue()
        advanceTimeBy(30_000)
        assertEquals("entry:x3", failing.state.track?.key)
        assertEquals("The instance couldn’t be reached.", failing.state.notice)
    }

    @Test fun readsAnAudioOverviewInTwoVoices() = runTest {
        val backend = Backend(mutableListOf(QueueItem("q1", artifact = Artifact("o1", "audio_overview", "ready", title = "Monday"))))
        val player = Player()
        val session = session(backend, player)
        session.refreshQueue()
        session.playQueue()
        advanceTimeBy(30_000)
        // The fake model fills samples with the voice index: host 0, then guest 3.
        assertEquals(listOf(0f, 3f), player.played)
        assertEquals(listOf("overview:o1"), backend.finished)
    }
}
