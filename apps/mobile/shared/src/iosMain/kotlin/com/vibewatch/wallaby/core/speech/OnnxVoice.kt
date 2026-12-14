@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.platform.NativeBytes
import platform.Foundation.NSData

/** One run of the voice model, as raw little-endian floats. */
class OnnxOutput(val waveform: NSData, val durations: NSData)

/**
 * ONNX Runtime as the iOS app runs it, through its C API in Swift (the runtime ships as an
 * xcframework, not a Kotlin library). Token ids arrive as little-endian int64s.
 */
interface OnnxEngine {
    /** Runs the graph; null when it failed, with the reason in [lastError]. */
    fun run(inputIds: NSData, tokenCount: Int, voice: Int, speed: Float): OnnxOutput?
    val lastError: String?
}

/** The natural voice on iOS: the shared [SpeechModel] contract over the Swift [OnnxEngine]. */
class OnnxSpeechModel(private val engine: OnnxEngine) : SpeechModel {
    override fun synthesize(inputIds: LongArray, voice: Int, speed: Float): Synthesis {
        val output = engine.run(NativeBytes.longData(inputIds), inputIds.size, voice, speed)
            ?: throw IllegalStateException(engine.lastError ?: "The voice could not speak this paragraph.")
        return Synthesis(NativeBytes.floats(output.waveform), NativeBytes.floats(output.durations))
    }

    companion object {
        /** The bundled model with the durations output added, ready for an ONNX Runtime session. */
        fun prepare(model: NSData): NSData = NativeBytes.data(OnnxGraph.withOutput(NativeBytes.bytes(model), Paradee.DURATIONS))
        const val WAVEFORM = Paradee.WAVEFORM
        const val DURATIONS = Paradee.DURATIONS
    }
}
