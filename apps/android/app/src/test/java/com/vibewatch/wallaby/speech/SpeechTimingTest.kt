package com.vibewatch.wallaby.speech

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechTimingTest {
    @Test fun `times words exactly as the browser does from the same frames`() {
        for (case in SpeechFixture.cases) {
            var samplesBefore = 0
            for ((index, chunk) in case.paragraph.chunks.withIndex()) {
                val browser = case.browser[index]
                assertEquals(chunk.tokenCount, browser.durations.size)
                val words = SpeechTiming.words(chunk, browser.durations, browser.samples, SpeechFixture.sampleRate, samplesBefore.toDouble() / SpeechFixture.sampleRate)
                assertEquals("${case.voice.id} chunk $index", browser.words, words.map { listOf(it.start.toLong(), it.end.toLong(), it.startMs, it.endMs) })
                samplesBefore += browser.samples
            }
        }
    }

    @Test fun `times unaligned words in proportion to their length`() {
        val chunk = PlannedChunk(0, 9, listOf(longArrayOf(0, 5, 0)), aligned = false, words = listOf(PlannedWord(0, 3, -1, -1, -1), PlannedWord(4, 9, -1, -1, -1)), firstPhoneme = 0, lastPhoneme = 2)
        val words = SpeechTiming.words(chunk, floatArrayOf(1f, 2f, 1f), samples = 24_000, sampleRate = 24_000, offsetSeconds = 2.0)
        assertEquals(listOf(SpokenWord(0, 3, 2_000, 2_375), SpokenWord(4, 9, 2_375, 3_000)), words)
    }

    @Test fun `falls back to raw frames when every frame rounds to zero, and to nothing without frames`() {
        val (start, end) = SpeechTiming.tokenTimes(floatArrayOf(0.2f, 0.4f, 0.2f), samples = 24_000, sampleRate = 24_000)!!
        assertEquals(0.25, start[1], 1e-6)
        assertEquals(0.75, end[1], 1e-6)
        assertEquals(null, SpeechTiming.tokenTimes(floatArrayOf(0f, 0f), 24_000, 24_000))
    }

    @Test fun `rounds halves to even like the model's frames`() {
        assertEquals(listOf(2.0, 4.0, 2.0, 3.0), listOf(2.5, 3.5, 2.4, 2.6).map(SpeechTiming::roundHalfToEven))
    }

    @Test fun `a word with no sound sits between its neighbours`() {
        // "a — b": the dash has neither phonemes nor a punctuation token.
        val chunk = PlannedChunk(0, 5, listOf(LongArray(4)), aligned = true,
            words = listOf(PlannedWord(0, 1, 1, 1, -1), PlannedWord(2, 3, -1, -1, -1), PlannedWord(4, 5, 2, 2, -1)), firstPhoneme = 1, lastPhoneme = 2)
        val words = SpeechTiming.words(chunk, floatArrayOf(4f, 4f, 4f, 4f), samples = 9_600, sampleRate = 24_000, offsetSeconds = 0.0)
        assertEquals(listOf(100L, 200L, 200L), words.map { it.startMs })
        assertTrue(words[1].startMs == words[1].endMs)
    }
}
