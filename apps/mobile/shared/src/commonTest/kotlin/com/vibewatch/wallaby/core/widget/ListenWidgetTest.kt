package com.vibewatch.wallaby.core.widget

import com.vibewatch.wallaby.core.api.Artifact
import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.UsageEvent
import com.vibewatch.wallaby.core.listen.ListenBackend
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.offline.Sealer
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import okio.Path.Companion.toPath
import okio.fakefilesystem.FakeFileSystem
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ListenWidgetTest {
    private fun item(id: String, entry: String, site: String? = "example.com") = QueueItem(id, entry = Entry(entry, "https://example.com/$entry", title = "Article $entry", domain = site))
    private fun briefing(status: String, date: String = "2026-12-14", minutes: Int = 0, reason: String? = null) = Briefing("b1", date, status, reason = reason, minutes = minutes)

    @Test fun saysToConnectWithoutAConnection() {
        assertEquals(ListenWidget(connected = false, title = "Open Wallaby to connect"), ListenWidgets.disconnected)
        assertEquals(false, ListenWidgets.disconnected.canPlay)
    }

    @Test fun offersTheUnfinishedLastTrackFirstWithHowFarItWasHeard() {
        val last = LastListen("entry:a", "Article a", "www.example.com", entryId = "a", paragraph = 5, paragraphCount = 20)
        val widget = ListenWidgets.of(null, last, listOf(item("q1", "a"), item("q2", "b"), item("q3", "c")), null, "2026-12-14")
        assertEquals("Article a", widget.title)
        assertEquals("example.com · 25% heard", widget.detail)
        assertEquals(0.25, widget.progress)
        assertEquals("2 more in your queue", widget.queue)
        assertTrue(widget.canPlay && !widget.playing)
        assertNull(widget.briefing)
        assertEquals(WidgetStart(Track.Article("a", "Article a", "www.example.com", resumeParagraph = 5), 5), ListenWidgets.upNext(last, emptyList()))
    }

    @Test fun movesOnToTheQueueOnceTheLastTrackIsFinished() {
        val last = LastListen("entry:a", "Article a", entryId = "a", paragraph = 20, paragraphCount = 20)
        val widget = ListenWidgets.of(null, last, listOf(item("q1", "a"), item("q2", "b")), null, "2026-12-14")
        assertEquals("Article b", widget.title)
        assertEquals("example.com", widget.detail)
        assertEquals("1 more in your queue", widget.queue)
        assertEquals("entry:b", ListenWidgets.upNext(last, listOf(item("q1", "a"), item("q2", "b")))?.track?.key)
        val overview = QueueItem("q9", artifact = Artifact("o1", "audio_overview", "ready", title = "Week in review"))
        assertEquals("Week in review", ListenWidgets.of(null, null, listOf(overview), null, "2026-12-14").title)
        val empty = ListenWidgets.of(null, last, emptyList(), null, "2026-12-14")
        assertEquals(ListenWidget(connected = true, title = "Nothing to listen to", detail = "Add articles to your listen queue"), empty)
    }

    @Test fun describesTodaysBriefing() {
        val today = "2026-12-14"
        assertEquals("Today’s briefing is being made", ListenWidgets.briefingLine(briefing("queued"), today))
        assertEquals("Today’s briefing is being made", ListenWidgets.briefingLine(briefing("running"), today))
        assertEquals("Today’s briefing is ready · 9 min", ListenWidgets.briefingLine(briefing("ready", minutes = 9), today))
        assertEquals("No briefing today: nothing new", ListenWidgets.briefingLine(briefing("skipped", reason = "no_new_articles"), today))
        assertEquals("No briefing today", ListenWidgets.briefingLine(briefing("skipped", reason = "credits"), today))
        assertEquals("Today’s briefing couldn’t be made", ListenWidgets.briefingLine(briefing("failed"), today))
        assertEquals("Today’s briefing isn’t ready yet", ListenWidgets.briefingLine(briefing("ready", date = "2026-12-13"), today))
        assertNull(ListenWidgets.briefingLine(null, today))
    }

    @Test fun travelsAsJson() {
        val widget = ListenWidget(connected = true, title = "Tides", detail = "example.com", progress = 0.5, playing = true, canPlay = true, queue = "1 more in your queue", briefing = "Today’s briefing is ready")
        assertEquals(widget, ListenWidget.fromJson(widget.toJson()))
        assertTrue(widget.toJson().contains("\"title\":\"Tides\""))
    }

    // The feed, with a session that plays each paragraph in 400 ms of virtual time.

    private fun paragraph(i: Int): PlannedParagraph {
        val text = "Word $i."
        return PlannedParagraph(i, text, listOf(PlannedChunk(0, text.length, listOf(longArrayOf(0, 10, 11, 0)), true,
            listOf(PlannedWord(0, 4, 1, 1, -1), PlannedWord(5, text.length, 2, 2, -1)), listOf(1, 2))), null)
    }

    private class Player : PcmPlayer {
        var paused = false
        override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) {
            var at = 0L
            while (at < 400) { delay(50); if (!paused) at += 50; onPosition(at) }
        }
        override fun pause() { paused = true }
        override fun resume() { paused = false }
        override fun setSpeed(speed: Float) = Unit
        override fun setVolume(volume: Float) = Unit
        override fun release() = Unit
    }

    private class Backend(val items: List<QueueItem>) : ListenBackend {
        override suspend fun plans(track: Track) = PlanSource { voice, from ->
            SpeechPlanPage(VOICE_MODEL, Voice(voice, NarrationVoice.of(voice).ordinal), 24_000, 10, from, (from until minOf(10, from + 4)).map { ListenWidgetTest().paragraph(it) })
        }
        override suspend fun queue() = items
        override suspend fun reached(track: Track.Article, paragraph: Int, paragraphCount: Int) = Unit
        override suspend fun finished(track: Track) = Unit
        override fun usage(event: UsageEvent) = Unit
    }

    private fun TestScope.feed(store: OfflineStore, items: List<QueueItem>, shown: MutableList<ListenWidget>): Pair<ListenSession, ListenWidgetFeed> {
        val model = SpeechModel { ids, voice, _ -> Synthesis(FloatArray(ids.size * 2_400) { voice.toFloat() }, FloatArray(ids.size) { 4f }) }
        val narrator = Narrator(backgroundScope, PlanSource { _, _ -> error("unused") }, { model }, Player(), compute = StandardTestDispatcher(testScheduler))
        val session = ListenSession(backgroundScope, narrator, Backend(items)) { testScheduler.currentTime }
        return session to ListenWidgetFeed(backgroundScope, session, store, { "2026-12-14" }) { shown += it }
    }

    @Test fun remembersWhatPlaysAndPlaysAndPausesFromTheButton() = runTest {
        val store = OfflineStore(FakeFileSystem(), "/offline".toPath(), Sealer.None) { 0 }
        store.putQueue(listOf(item("q1", "a"), item("q2", "b")))
        store.putBriefing(briefing("ready", minutes = 9))
        val shown = mutableListOf<ListenWidget>()
        val (session, feed) = feed(store, listOf(item("q1", "a"), item("q2", "b")), shown)
        runCurrent()
        assertEquals("Article a", shown.last().title)
        assertEquals("Today’s briefing is ready · 9 min", shown.last().briefing)

        feed.toggle()
        advanceTimeBy(1_300)
        assertEquals(NarrationStatus.Playing, session.state.narration.status)
        assertTrue(shown.last().playing)
        assertEquals("entry:a", store.lastListen()?.key)
        assertTrue(store.lastListen()!!.paragraph >= 2, "${store.lastListen()}")
        assertEquals(10, store.lastListen()?.paragraphCount)

        feed.toggle()
        runCurrent()
        assertEquals(NarrationStatus.Paused, session.state.narration.status)
        assertEquals(false, shown.last().playing)
        val heard = store.lastListen()!!.paragraph

        // A new session (the app was closed) carries on from the paragraph the store kept.
        val shownLater = mutableListOf<ListenWidget>()
        val (later, laterFeed) = feed(store, emptyList(), shownLater)
        runCurrent()
        assertEquals("Article a", shownLater.last().title)
        assertEquals("example.com · ${heard * 10}% heard", shownLater.last().detail)
        laterFeed.toggle()
        advanceTimeBy(100)
        assertEquals("a", (later.state.track as Track.Article).entryId)
        assertEquals(heard, later.state.narration.paragraph)
        session.stop()
        later.stop()
    }

    @Test fun movesOnOnceWhatPlayedWasHeardToTheEnd() = runTest {
        val store = OfflineStore(FakeFileSystem(), "/offline".toPath(), Sealer.None) { 0 }
        store.putQueue(listOf(item("q1", "a"), item("q2", "b")))
        val shown = mutableListOf<ListenWidget>()
        val (session, feed) = feed(store, emptyList(), shown)
        session.setSleepTimer(com.vibewatch.wallaby.core.listen.SleepTimer.EndOfArticle)
        feed.toggle()
        advanceTimeBy(10_000)
        assertEquals(NarrationStatus.Finished, session.state.narration.status)
        assertTrue(store.lastListen()!!.finished, "${store.lastListen()}")
        assertEquals("Article b", shown.last().title)
        assertEquals(false, shown.last().playing)
        session.stop()
    }
}
