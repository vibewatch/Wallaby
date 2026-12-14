package com.vibewatch.wallaby.core.speech

/** One model call's audio (mono floats in [-1, 1]) and per-token duration frames. */
class Synthesis(val samples: FloatArray, val durations: FloatArray)

/** Turns one row of token ids into speech; [ParadeeModel] on the device, a fake in tests. */
fun interface SpeechModel {
    @Throws(Exception::class)
    fun synthesize(inputIds: LongArray, voice: Int, speed: Float): Synthesis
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
