package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.WallabyException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NarratorTest {
    /** Paragraph i reads "Word i." as one chunk of one model call. */
    private fun page(voice: String, from: Int, count: Int = 2, total: Int = 3, model: String = VOICE_MODEL) = SpeechPlanPage(
        model, Voice(voice, NarrationVoice.of(voice).ordinal), 24_000, total, from,
        (from until minOf(total, from + count)).map { i ->
            val text = "Word $i."
            PlannedParagraph(i, text, listOf(PlannedChunk(0, text.length, listOf(longArrayOf(0, 10, 11, 0)), true,
                listOf(PlannedWord(0, 4, 1, 1, -1), PlannedWord(5, text.length, 2, 2, -1)), listOf(1, 2))))
        },
    )

    /** Every token lasts 4 frames (100 ms); a paragraph is 400 ms. */
    private val model = SpeechModel { ids, _, _ -> Synthesis(FloatArray(ids.size * 2_400), FloatArray(ids.size) { 4f }) }

    private class FakePlayer : PcmPlayer {
        val played = mutableListOf<Int>()
        var gate: CompletableDeferred<Unit>? = null
        var rate = 1f
        var paused = false
        override suspend fun play(samples: FloatArray, sampleRate: Int, onPosition: (Long) -> Unit) {
            played += samples.size
            onPosition(150)
            gate?.await()
        }
        override fun pause() { paused = true }
        override fun resume() { paused = false }
        override fun setSpeed(speed: Float) { rate = speed }
        override fun setVolume(volume: Float) = Unit
        override fun release() = Unit
    }

    private fun TestScope.narrator(player: PcmPlayer, plans: PlanSource) =
        Narrator(this, plans, { model }, player, compute = StandardTestDispatcher(testScheduler))

    @Test fun readsEveryParagraphInOrderAPageOfPlansAtATime() = runTest {
        val requests = mutableListOf<Pair<String, Int>>()
        val player = FakePlayer()
        val narrator = narrator(player) { voice, from -> requests += voice to from; page(voice, from) }
        narrator.start(0)
        advanceUntilIdle()
        assertEquals(listOf(9_600, 9_600, 9_600), player.played)
        assertEquals(listOf("af_heart" to 0, "af_heart" to 2), requests)
        assertEquals(NarrationStatus.Finished, narrator.state.status)
        assertEquals(3, narrator.state.paragraphCount)
    }

    @Test fun highlightsTheWordBeingHeardAndPauses() = runTest {
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val narrator = narrator(player) { voice, from -> page(voice, from) }
        narrator.start(0)
        advanceUntilIdle()
        // 150 ms in: "Word" (100-200 ms) is being spoken.
        assertEquals(NarrationStatus.Playing, narrator.state.status)
        assertEquals("Word 0.", narrator.state.text)
        assertEquals(0 until 4, narrator.state.word)
        assertEquals(0 until 7, narrator.state.sentence)
        narrator.toggle()
        assertEquals(NarrationStatus.Paused, narrator.state.status)
        assertTrue(player.paused)
        narrator.toggle()
        assertEquals(NarrationStatus.Playing, narrator.state.status)
        narrator.setSpeed(1.5f)
        assertEquals(1.5f, player.rate)
        narrator.release()
    }

    @Test fun skipsParagraphsAndRemakesTheSpeechInAnotherVoice() = runTest {
        val requests = mutableListOf<Pair<String, Int>>()
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val narrator = narrator(player) { voice, from -> requests += voice to from; page(voice, from) }
        narrator.start(0)
        advanceUntilIdle()
        narrator.next()
        advanceUntilIdle()
        assertEquals(1, narrator.state.paragraph)
        narrator.setVoice(NarrationVoice.Fable)
        advanceUntilIdle()
        assertEquals(NarrationVoice.Fable, narrator.state.voice)
        assertEquals(1, narrator.state.paragraph)
        assertEquals("bm_fable" to 1, requests.last())
        narrator.previous()
        advanceUntilIdle()
        assertEquals("Word 0.", narrator.state.text)
        narrator.release()
    }

    @Test fun explainsWhyTheVoiceCannotStart() = runTest {
        val narrator = narrator(FakePlayer()) { _, _ -> throw WallabyException("Natural voice come with Wallaby Plus.", 402, "plan_required") }
        narrator.start(0)
        advanceUntilIdle()
        assertEquals(NarrationStatus.Failed, narrator.state.status)
        assertEquals("The natural voice comes with Wallaby Plus. See Plans on the web.", narrator.state.message)

        val other = narrator(FakePlayer()) { voice, from -> page(voice, from, model = "another-model") }
        other.start(0)
        advanceUntilIdle()
        assertEquals("Your Wallaby instance uses a different voice model. Update the app to listen.", other.state.message)

        val empty = narrator(FakePlayer()) { voice, from -> page(voice, from, total = 0) }
        empty.start(0)
        advanceUntilIdle()
        assertEquals("This article has nothing to read aloud.", empty.state.message)
    }
}
