package com.vibewatch.wallaby.core.speech

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import java.nio.LongBuffer

/**
 * Kokoro-82M v1.1-zh (int8) on ONNX Runtime's CPU provider, read from the downloaded file at
 * [modelPath] (127 MB, so it is not copied onto the heap). The graph already returns per-token
 * durations, as int64 frames; they are handed on as floats like Paradee's. Calls are serialized.
 */
class KokoroModel(modelPath: String, threads: Int = 2) : AutoCloseable {
    private val environment = OrtEnvironment.getEnvironment().apply {
        runCatching { setTelemetry(false) }
    }
    private val session: OrtSession = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(threads)
        // Threads sleep between runs instead of spinning: a paragraph is made, then the voice
        // plays it for many seconds, and spinning would keep cores busy for nothing.
        options.addConfigEntry("session.intra_op.allow_spinning", "0")
        options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        environment.createSession(modelPath, options)
    }

    /** The shared [SpeechModel] over this session; add each voice's styles to it before speaking. */
    val speech = KokoroSpeechModel(::run)

    @Synchronized
    fun run(inputIds: LongArray, style: FloatArray, speed: Float): Synthesis {
        val tensors = mapOf(
            Kokoro.INPUT_IDS to OnnxTensor.createTensor(environment, LongBuffer.wrap(inputIds), longArrayOf(1, inputIds.size.toLong())),
            Kokoro.STYLE to OnnxTensor.createTensor(environment, FloatBuffer.wrap(style), longArrayOf(1, Kokoro.STYLE_SIZE.toLong())),
            Kokoro.SPEED to OnnxTensor.createTensor(environment, FloatBuffer.wrap(floatArrayOf(speed)), longArrayOf(1)),
        )
        try {
            session.run(tensors, setOf(Kokoro.WAVEFORM, Kokoro.DURATIONS)).use { result ->
                val waveform = (result.get(Kokoro.WAVEFORM).get() as OnnxTensor).floatBuffer
                val frames = (result.get(Kokoro.DURATIONS).get() as OnnxTensor).longBuffer
                return Synthesis(
                    FloatArray(waveform.remaining()).also(waveform::get),
                    FloatArray(frames.remaining()) { frames.get(it).toFloat() },
                )
            }
        } finally {
            tensors.values.forEach(OnnxTensor::close)
        }
    }

    override fun close() = session.close()
}
