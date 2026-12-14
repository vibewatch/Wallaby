package com.vibewatch.wallaby.core.speech

import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import java.io.File
import kotlin.math.abs

/**
 * The real model on ONNX Runtime (the JVM build, same API as Android's), with the inputs the server
 * planned: it must speak, report a duration for every token, and land each word where the browser does.
 */
class ParadeeModelTest {
    companion object {
        private lateinit var model: ParadeeModel

        @BeforeClass @JvmStatic fun load() {
            val directory = File(System.getProperty("wallaby.voice") ?: error("Run through Gradle, which fetches the voice"))
            model = ParadeeModel(directory.resolve("paradee_int8.onnx").readBytes())
        }

        @AfterClass @JvmStatic fun close() = model.close()
    }

    @Test fun `speaks every planned chunk with a duration for each token`() {
        for (case in SpeechFixture.cases) {
            for ((index, chunk) in case.paragraph.chunks.withIndex()) {
                val browser = case.browser[index]
                val calls = chunk.inputs.map { model.synthesize(it, case.voice.index, 1f) }
                val durations = calls.flatMap { it.durations.toList() }
                val samples = calls.sumOf { it.samples.size }
                assertEquals(chunk.tokenCount, durations.size)
                // Each frame is 600 samples; the audio is exactly as long as its frames.
                assertEquals(durations.sumOf { SpeechTiming.roundHalfToEven(it.toDouble()) }.toInt() * 600, samples)
                // ONNX Runtime's CPU kernels may round an int8 product differently from WASM; allow a frame or two.
                val differing = durations.indices.count { abs(durations[it] - browser.durations[it]) > 0.5f }
                assertTrue("${case.voice.id} chunk $index: $differing of ${durations.size} frames differ", differing <= durations.size / 10)
                assertTrue("${case.voice.id} chunk $index is ${samples} samples, browser ${browser.samples}", abs(samples - browser.samples) <= 600 * 6)
                val peak = calls.maxOf { call -> call.samples.maxOf { abs(it) } }
                assertTrue("expected audible speech, peak $peak", peak > 0.01f && peak <= 1.5f)
            }
        }
    }

    @Test fun `highlights each word within a few frames of the browser`() {
        for (case in SpeechFixture.cases) {
            val spoken = speak(model, case.paragraph, case.voice, SpeechFixture.sampleRate)
            val browser = case.browser.flatMap { it.words }
            assertEquals(browser.map { it[0].toInt() to it[1].toInt() }, spoken.words.map { it.start to it.end })
            for ((word, expected) in spoken.words.zip(browser)) {
                assertTrue("${case.paragraph.text.substring(word.start, word.end)} starts at ${word.startMs}, browser ${expected[2]}", abs(word.startMs - expected[2]) <= 150)
            }
            assertTrue(spoken.words.zipWithNext().all { (a, b) -> a.startMs <= b.startMs })
            assertTrue(spoken.words.last().endMs <= spoken.durationMs + 1)
        }
    }
}
