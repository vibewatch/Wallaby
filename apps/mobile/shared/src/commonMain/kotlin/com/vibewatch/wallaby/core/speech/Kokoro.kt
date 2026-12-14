package com.vibewatch.wallaby.core.speech

import kotlin.concurrent.Volatile

/**
 * Kokoro-82M v1.1-zh, the Chinese natural voice (Apache-2.0). The server plans the tokens
 * (`apps/web/lib/ondevice-tts/zh`); the device downloads the int8 model and a voice once, checks
 * their SHA-256 ([SpeechModelFiles]), and runs them. The graph takes `input_ids` [1, n] (int64),
 * `style` [1, 256] (float), and `speed` [1] (float), and returns `waveform` and `duration`: int64
 * frames of 600 samples per token, pads included, which time each character like Paradee's words.
 */
object Kokoro {
    const val MODEL = CHINESE_VOICE_MODEL
    const val INPUT_IDS = "input_ids"
    const val STYLE = "style"
    const val SPEED = "speed"
    const val WAVEFORM = "waveform"
    const val DURATIONS = "duration"

    /** Floats per style vector, and vectors per voice: one for each run length. */
    const val STYLE_SIZE = 256
    const val STYLE_ROWS = 510

    /** A voice file (`voices/zf_001.bin`, float32 little-endian [510, 1, 256]) as floats. */
    fun styles(bytes: ByteArray): FloatArray {
        require(bytes.size == STYLE_ROWS * STYLE_SIZE * 4) { "A Kokoro voice is ${STYLE_ROWS * STYLE_SIZE * 4} bytes, not ${bytes.size}" }
        return FloatArray(bytes.size / 4) { i ->
            val at = i * 4
            Float.fromBits(
                (bytes[at].toInt() and 0xff) or ((bytes[at + 1].toInt() and 0xff) shl 8) or
                    ((bytes[at + 2].toInt() and 0xff) shl 16) or ((bytes[at + 3].toInt() and 0xff) shl 24),
            )
        }
    }

    /** The style vector for one model call of [tokenCount] ids, the two pads included: the row for its phoneme count. */
    fun style(styles: FloatArray, tokenCount: Int): FloatArray {
        val row = (tokenCount - 2).coerceIn(0, STYLE_ROWS - 1)
        return styles.copyOfRange(row * STYLE_SIZE, (row + 1) * STYLE_SIZE)
    }
}

/**
 * Kokoro on any runtime: [run] does one model call with a style vector; the voice tables are
 * added as they are downloaded, by the plan's voice index.
 */
class KokoroSpeechModel(private val run: (inputIds: LongArray, style: FloatArray, speed: Float) -> Synthesis) : SpeechModel {
    // Replaced whole, never changed in place: paragraphs are spoken on other threads.
    @Volatile
    private var voices: Map<Int, FloatArray> = emptyMap()

    fun hasVoice(index: Int): Boolean = index in voices

    fun addVoice(index: Int, styles: FloatArray) {
        voices = voices + (index to styles)
    }

    override fun synthesize(inputIds: LongArray, voice: Int, speed: Float): Synthesis {
        val styles = voices[voice] ?: throw IllegalStateException("The Chinese voice is not downloaded yet.")
        return run(inputIds, Kokoro.style(styles, inputIds.size), speed)
    }
}
