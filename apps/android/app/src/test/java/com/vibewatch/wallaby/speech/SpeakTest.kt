package com.vibewatch.wallaby.speech

import org.junit.Assert.assertEquals
import org.junit.Test

class SpeakTest {
    @Test fun `joins chunks and model calls, timing words across the whole paragraph`() {
        val calls = mutableListOf<Pair<Int, Int>>()
        // Every token lasts 4 frames (100 ms); audio is 600 samples per frame.
        val model = SpeechModel { ids, voice, _ -> calls += ids.size to voice; Synthesis(FloatArray(ids.size * 2_400), FloatArray(ids.size) { 4f }) }
        val paragraph = PlannedParagraph(2, "Hi there. Bye.", listOf(
            PlannedChunk(0, 9, listOf(longArrayOf(0, 1, 2, 0), longArrayOf(0, 3, 0)), aligned = true,
                words = listOf(PlannedWord(0, 2, 1, 1, -1), PlannedWord(3, 9, 2, 5, -1)), firstPhoneme = 1, lastPhoneme = 5),
            PlannedChunk(10, 14, listOf(longArrayOf(0, 4, 0)), aligned = true, words = listOf(PlannedWord(10, 14, 1, 1, -1)), firstPhoneme = 1, lastPhoneme = 1),
        ))
        val spoken = speak(model, paragraph, Voice("bm_fable", 3), sampleRate = 24_000)
        assertEquals(listOf(4 to 3, 3 to 3, 3 to 3), calls)
        assertEquals(10 * 2_400, spoken.samples.size)
        assertEquals(1_000L, spoken.durationMs)
        assertEquals(listOf(SpokenWord(0, 2, 100, 200), SpokenWord(3, 9, 200, 600), SpokenWord(10, 14, 800, 900)), spoken.words)
    }
}
