package com.vibewatch.wallaby.speech

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import java.nio.LongBuffer

/** One model call's audio (mono floats in [-1, 1]) and per-token duration frames. */
class Synthesis(val samples: FloatArray, val durations: FloatArray)

/** Turns one row of token ids into speech; [ParadeeModel] on the device, a fake in tests. */
fun interface SpeechModel {
    fun synthesize(inputIds: LongArray, voice: Int, speed: Float): Synthesis
}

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

    companion object {
        const val WAVEFORM = "waveform"
        /** Paradee's per-token durations, 600 samples (25 ms) per frame. */
        const val DURATIONS = "/Clip_output_0"
    }
}

/** A paragraph's audio, its sentence-sized chunks (offsets in [text]), and its words' times, ready to play. */
class SpokenParagraph(val index: Int, val text: String, val samples: FloatArray, val sampleRate: Int, val words: List<SpokenWord>, val chunks: List<IntRange>) {
    val durationMs: Long get() = samples.size * 1000L / sampleRate
}

/** Speaks a planned paragraph chunk by chunk, as the browser's worker does, timing every word. */
fun speak(model: SpeechModel, paragraph: PlannedParagraph, voice: Voice, sampleRate: Int, speed: Float = 1f): SpokenParagraph {
    val parts = mutableListOf<FloatArray>()
    val words = mutableListOf<SpokenWord>()
    var samplesBefore = 0
    for (chunk in paragraph.chunks) {
        val calls = chunk.inputs.map { model.synthesize(it, voice.index, speed) }
        val chunkSamples = calls.sumOf { it.samples.size }
        val durations = FloatArray(calls.sumOf { it.durations.size }).also { all ->
            var at = 0
            for (call in calls) { call.durations.copyInto(all, at); at += call.durations.size }
        }
        words += SpeechTiming.words(chunk, durations, chunkSamples, sampleRate, samplesBefore.toDouble() / sampleRate)
        calls.forEach { parts += it.samples }
        samplesBefore += chunkSamples
    }
    val samples = FloatArray(samplesBefore).also { all ->
        var at = 0
        for (part in parts) { part.copyInto(all, at); at += part.size }
    }
    return SpokenParagraph(paragraph.index, paragraph.text, samples, sampleRate, words, paragraph.chunks.map { it.start until it.end })
}
