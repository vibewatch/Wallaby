package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.WallabyException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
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
        var idled = 0
        override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) {
            played += samples.size
            onPosition(150)
            gate?.await()
        }
        override fun pause() { paused = true }
        override fun idle() { idled += 1 }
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
        // The plans are asked for with one voice per language, English first.
        assertEquals(listOf("af_heart,zf_001" to 0, "af_heart,zf_001" to 2), requests)
        assertEquals(NarrationStatus.Finished, narrator.state.status)
        assertEquals(3, narrator.state.paragraphCount)
        // Nothing more to play: the audio output may rest.
        assertEquals(1, player.idled)
    }

    @Test fun restsTheAudioOutputOnlyAWhileAfterReadingEnds() = runTest {
        val player = FakePlayer()
        val narrator = narrator(player) { voice, from -> page(voice, from) }
        narrator.start(0)
        advanceTimeBy(1_000)
        runCurrent()
        assertEquals(NarrationStatus.Finished, narrator.state.status)
        // The queue's next track usually follows within seconds: the output stays ready for it.
        assertEquals(0, player.idled)
        narrator.start(0)
        advanceTimeBy(1_000)
        runCurrent()
        advanceTimeBy(28_000)
        runCurrent()
        assertEquals(0, player.idled)
        advanceTimeBy(3_000)
        runCurrent()
        assertEquals(1, player.idled)
        narrator.release()
    }

    @Test fun highlightsTheWordBeingHeardAndPauses() = runTest {
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val narrator = narrator(player) { voice, from -> page(voice, from) }
        narrator.start(0)
        advanceUntilIdle()
        // 150 ms in: "Word" (100-200 ms) is being spoken.
        assertEquals(NarrationStatus.Playing, narrator.state.status)
        assertEquals("Word 0.", narrator.state.text)
        assertEquals(0 until 4, narrator.words.value)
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

    @Test fun followsTheWordOnlyWhileAScreenShowsIt() = runTest {
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val narrator = narrator(player) { voice, from -> page(voice, from) }
        narrator.setFollowing(false)
        val states = mutableListOf<NarrationState>()
        backgroundScope.launch { narrator.states.collect { states += it } }
        narrator.start(0)
        advanceUntilIdle()
        // With the screen off the sentence is kept (for a highlight from the lock screen), not the word.
        assertEquals(null, narrator.words.value)
        assertEquals(0 until 7, narrator.state.sentence)
        narrator.setFollowing(true)
        narrator.stop()
        assertEquals(NarrationStatus.Idle, narrator.state.status)
        assertEquals(1, player.idled)
        assertTrue(states.none { it.status == NarrationStatus.Failed })
        narrator.release()
    }

    @Test fun pausesWhileTheNextParagraphIsBeingMade() = runTest {
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val plansReady = CompletableDeferred<Unit>()
        val narrator = narrator(player) { voice, from -> plansReady.await(); page(voice, from) }
        narrator.start(0)
        advanceUntilIdle()
        assertEquals(NarrationStatus.Preparing, narrator.state.status)
        // The apps show Pause here; tapping it pauses, and the paragraph doesn't start once it's made.
        narrator.toggle()
        assertEquals(NarrationStatus.Paused, narrator.state.status)
        plansReady.complete(Unit)
        advanceUntilIdle()
        assertEquals(NarrationStatus.Paused, narrator.state.status)
        assertTrue(player.paused)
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
        assertEquals("bm_fable,zf_001" to 1, requests.last())
        narrator.previous()
        advanceUntilIdle()
        assertEquals("Word 0.", narrator.state.text)
        narrator.release()
    }

    @Test fun makesEachParagraphOnceAndNotThoseSkippedPast() = runTest {
        val made = mutableListOf<Int>()
        // Token 10 + i marks paragraph i, so the model knows which one it speaks.
        val counting = SpeechModel { ids, _, _ -> made += (ids[1] - 10).toInt(); Synthesis(FloatArray(ids.size * 2_400), FloatArray(ids.size) { 4f }) }
        fun numbered(voice: String, from: Int) = page(voice, from, count = 4, total = 8).let { page ->
            SpeechPlanPage(page.model, page.voice, page.sampleRate, page.paragraphCount, page.from, page.paragraphs.map { paragraph ->
                PlannedParagraph(paragraph.index, paragraph.text, paragraph.chunks.map { chunk ->
                    PlannedChunk(chunk.start, chunk.end, listOf(longArrayOf(0, 10L + paragraph.index, 11, 0)), chunk.aligned, chunk.words, chunk.edges)
                })
            })
        }
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val later = CompletableDeferred<Unit>()
        val narrator = Narrator(this, { voice, from -> if (from >= 4) later.await(); numbered(voice, from) }, { counting }, player, compute = StandardTestDispatcher(testScheduler))
        narrator.start(0)
        advanceUntilIdle()
        assertEquals(listOf(0, 1), made)
        narrator.next()
        advanceUntilIdle()
        // Previous plays the paragraph just read without making it again.
        narrator.previous()
        advanceUntilIdle()
        assertEquals("Word 0.", narrator.state.text)
        assertEquals(listOf(0, 1, 2), made)
        // Skipped past before it is made (its plans are on their way): it isn't made after all.
        narrator.start(5)
        runCurrent()
        narrator.start(3)
        advanceUntilIdle()
        later.complete(Unit)
        advanceUntilIdle()
        assertEquals(3, narrator.state.paragraph)
        assertEquals(listOf(0, 1, 2, 3, 4), made)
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

    @Test fun readsChineseWithTheChineseModelAndVoice() = runTest {
        val download = ModelDownload(ModelFile("/api/speech-models/m/model.onnx", "a".repeat(64), 10), ModelFile("/api/speech-models/m/voices/zm_010.bin", "b".repeat(64), 10))
        val requests = mutableListOf<String>()
        val choices = mutableListOf<ModelChoice>()
        val plans = PlanSource { voice, from ->
            requests += voice
            val chinese = NarrationVoice.of(voice, "zh")
            val base = page(voice, from, model = CHINESE_VOICE_MODEL)
            SpeechPlanPage(base.model, Voice(chinese.id, NarrationVoice.forLanguage("zh").indexOf(chinese)), 24_000, base.paragraphCount, from, base.paragraphs, "zh", download)
        }
        val player = FakePlayer().apply { gate = CompletableDeferred() }
        val narrator = Narrator(this, plans, { choice -> choices += choice; model }, player, compute = StandardTestDispatcher(testScheduler), chineseVoice = NarrationVoice.ChineseMale2)
        narrator.start(0)
        advanceUntilIdle()
        assertEquals("af_heart,zm_010", requests.first())
        assertEquals("zh", narrator.state.language)
        assertEquals(NarrationVoice.ChineseMale2, narrator.state.currentVoice)
        assertEquals(CHINESE_VOICE_MODEL, choices.first().model)
        assertEquals(Voice("zm_010", 4), choices.first().voice)
        assertEquals(download, choices.first().download)

        // An English voice is kept for later without remaking the Chinese speech.
        val asked = requests.size
        narrator.setVoice(NarrationVoice.Puck)
        advanceUntilIdle()
        assertEquals(asked, requests.size)
        assertEquals("am_puck,zm_010", narrator.state.voicePreference)
        // A Chinese voice remakes it.
        narrator.setVoice(NarrationVoice.ChineseFemale2)
        advanceUntilIdle()
        assertEquals("am_puck,zf_002", requests.last())
        narrator.release()
    }

    @Test fun savesOneVoicePerLanguage() {
        assertEquals(NarrationVoice.Heart, NarrationVoice.of(null))
        assertEquals(NarrationVoice.ChineseFemale1, NarrationVoice.of(null, "zh"))
        assertEquals(NarrationVoice.Fable, NarrationVoice.of("bm_fable"))
        assertEquals(NarrationVoice.ChineseFemale1, NarrationVoice.of("bm_fable", "zh"))
        assertEquals(NarrationVoice.ChineseMale3, NarrationVoice.of("af_heart,zm_011", "zh"))
        assertEquals("bm_fable,zf_001", NarrationVoice.preference("bm_fable"))
        assertEquals("af_heart,zm_009", NarrationVoice.preference("zm_009"))
        assertEquals(listOf("zf_001", "zf_002", "zf_003", "zm_009", "zm_010", "zm_011"), NarrationVoice.forLanguage("zh").map { it.id })
        assertEquals("zh", speechLanguageOf("zh-CN"))
        assertEquals("en", speechLanguageOf(null))
        assertEquals(null, speechLanguageOf("fr"))
    }
}
