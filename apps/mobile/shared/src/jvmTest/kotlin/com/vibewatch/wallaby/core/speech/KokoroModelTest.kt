package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.json
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.BeforeClass
import org.junit.Test
import java.io.File
import java.security.MessageDigest
import kotlin.math.abs

/**
 * The real Chinese model on ONNX Runtime (the JVM build, same API as Android's) with a plan the
 * server made (`planChineseParagraph`): it must speak, give every token a duration, and time each
 * character inside the audio. Skipped unless WALLABY_KOKORO_DIR holds the downloaded files.
 */
class KokoroModelTest {
    companion object {
        private const val MODEL_SHA256 = "58b9b997faeaf42b427bac24c8a6246b236b0561311f6b118318cd9d2f47acb1"
        private const val VOICE_SHA256 = "0a89ec12bb93fb9c74077924daf02568baad64e1f869389f5aaee01a386035f8"
        private var model: KokoroModel? = null
        private val directory = System.getProperty("wallaby.kokoro").orEmpty().takeIf { it.isNotBlank() }?.let(::File)

        // The server's plan for 你好，世界！我有3本书，每天读一点儿。 with voice zf_001.
        private const val PLAN = """{"index":0,"text":"你好，世界！我有3本书，每天读一点儿。","chunks":[{"start":0,"end":6,"inputs":[[0,73,127,172,88,108,169,3,16,95,144,173,89,105,173,5,0]],"aligned":true,"words":[[0,1,1,3,-1],[1,2,4,6,-1],[3,4,9,11,-1],[4,5,12,14,-1]],"edges":[1,15]},{"start":6,"end":19,"inputs":[[0,168,172,154,169,7,98,117,171,7,30,121,169,95,134,171,3,16,37,107,169,49,146,171,7,40,134,172,7,127,173,40,146,34,169,4,0]],"aligned":true,"words":[[6,7,1,2,-1],[7,8,3,4,-1],[8,9,6,8,-1],[9,10,10,12,-1],[10,11,13,15,-1],[12,13,18,20,-1],[13,14,21,23,-1],[14,15,25,27,-1],[15,16,29,30,-1],[16,18,31,34,-1]],"edges":[1,35]}]}"""

        private fun sha256(file: File): String = MessageDigest.getInstance("SHA-256").let { digest ->
            file.inputStream().use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) { val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
            }
            digest.digest().joinToString("") { "%02x".format(it) }
        }

        @BeforeClass @JvmStatic fun load() {
            val file = directory?.resolve("model_int8.onnx")
            assumeTrue("WALLABY_KOKORO_DIR is not set to the downloaded Chinese voice", file != null && file.isFile)
            assertEquals(MODEL_SHA256, sha256(file!!))
            val voice = directory!!.resolve("zf_001.bin")
            assertEquals(VOICE_SHA256, sha256(voice))
            model = KokoroModel(file.absolutePath, threads = 4).also { it.speech.addVoice(0, Kokoro.styles(voice.readBytes())) }
        }

        @AfterClass @JvmStatic fun close() {
            model?.close()
        }
    }

    private val paragraph = json.decodeFromString(PlannedParagraph.serializer(), PLAN)

    @Test fun `speaks every chunk with a duration for each token`() {
        val speech = model!!.speech
        for (chunk in paragraph.chunks) {
            val started = System.nanoTime()
            val calls = chunk.inputs.map { speech.synthesize(it, 0, 1f) }
            val elapsedMs = (System.nanoTime() - started) / 1_000_000
            val durations = calls.flatMap { it.durations.toList() }
            val samples = calls.sumOf { it.samples.size }
            assertEquals(chunk.tokenCount, durations.size)
            // Every token frame is 600 samples, and the audio is exactly as long as its frames.
            assertEquals(durations.sumOf { it.toDouble() }.toInt() * 600, samples)
            assertTrue("every phoneme is voiced", durations.subList(1, durations.size - 1).count { it > 0f } >= durations.size / 2)
            val peak = calls.maxOf { call -> call.samples.maxOf { abs(it) } }
            assertTrue("expected audible speech, peak $peak", peak > 0.01f && peak <= 1.5f)
            println("Kokoro zh: ${chunk.tokenCount} tokens, ${samples * 1000L / 24_000} ms of audio in $elapsedMs ms")
        }
    }

    @Test fun `times each character inside the audio, in order`() {
        val spoken = speak(model!!.speech, paragraph, Voice("zf_001", 0), 24_000)
        assertEquals(paragraph.chunks.flatMap { chunk -> chunk.words.map { it.start to it.end } }, spoken.words.map { it.start to it.end })
        assertEquals("儿 is lit with 点", "点儿", paragraph.text.substring(spoken.words.last().start, spoken.words.last().end))
        assertTrue(spoken.words.zipWithNext().all { (a, b) -> a.startMs <= b.startMs && a.endMs <= b.startMs + 1 })
        assertTrue(spoken.words.all { it.endMs > it.startMs })
        assertTrue(spoken.words.last().endMs <= spoken.durationMs + 1)
        // 你 starts after the leading pad's silence and before the first second.
        assertTrue(spoken.words.first().startMs in 1..1_000)
    }
}
