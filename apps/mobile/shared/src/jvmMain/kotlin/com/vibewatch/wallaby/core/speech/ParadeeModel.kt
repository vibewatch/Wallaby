package com.vibewatch.wallaby.core.speech

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import java.nio.LongBuffer

/**
 * Paradee-8M v1.3 on ONNX Runtime's CPU provider: the same model and graph output the web reader
 * runs in the browser (apps/web/lib/ondevice-tts/paradee.ts). Calls are serialized; an 8M-parameter
 * model speaks a sentence in a fraction of its length on a phone.
 */
class ParadeeModel(modelBytes: ByteArray, threads: Int = 2) : SpeechModel, AutoCloseable {
    private val environment = OrtEnvironment.getEnvironment().apply {
        // No usage reports to Microsoft; the telemetry provider is also removed from the manifest.
        runCatching { setTelemetry(false) }
    }
    private val session: OrtSession = OrtSession.SessionOptions().use { options ->
        options.setIntraOpNumThreads(threads)
        // Threads sleep between runs instead of spinning: a paragraph is made, then the voice
        // plays it for many seconds, and spinning would keep cores busy for nothing.
        options.addConfigEntry("session.intra_op.allow_spinning", "0")
        options.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        environment.createSession(OnnxGraph.withOutput(modelBytes, DURATIONS), options)
    }
    private val takesVoice = "voice" in session.inputNames

    @Synchronized
    override fun synthesize(inputIds: LongArray, voice: Int, speed: Float): Synthesis {
        val tensors = buildMap {
            put("input_ids", OnnxTensor.createTensor(environment, LongBuffer.wrap(inputIds), longArrayOf(1, inputIds.size.toLong())))
            put("speed", OnnxTensor.createTensor(environment, FloatBuffer.wrap(floatArrayOf(speed)), longArrayOf(1)))
            if (takesVoice) put("voice", OnnxTensor.createTensor(environment, LongBuffer.wrap(longArrayOf(voice.toLong())), longArrayOf(1)))
        }
        try {
            session.run(tensors, setOf(WAVEFORM, DURATIONS)).use { result ->
                return Synthesis(floats(result.get(WAVEFORM).get() as OnnxTensor), floats(result.get(DURATIONS).get() as OnnxTensor))
            }
        } finally {
            tensors.values.forEach(OnnxTensor::close)
        }
    }

    override fun close() = session.close()

    private fun floats(tensor: OnnxTensor): FloatArray {
        val buffer = tensor.floatBuffer
        return FloatArray(buffer.remaining()).also(buffer::get)
    }

    private companion object {
        const val WAVEFORM = Paradee.WAVEFORM
        const val DURATIONS = Paradee.DURATIONS
    }
}
