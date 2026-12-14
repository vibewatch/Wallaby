package com.vibewatch.wallaby.core.speech

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToLong

/** A word being spoken: UTF-16 offsets in its paragraph and when it is heard, from the paragraph's start. */
data class SpokenWord(val start: Int, val end: Int, val startMs: Long, val endMs: Long)

/**
 * Times a chunk's words from the duration frames the model returned for its tokens. A port of
 * `tokenTimes`, `timeAlignedWords`, and the millisecond rounding in `buildDurationWordAlignmentData`
 * (apps/web/lib/ondevice-tts/word-timestamps.ts); keep them in step, the fixture test checks it.
 */
object SpeechTiming {
    fun words(chunk: PlannedChunk, durations: FloatArray, samples: Int, sampleRate: Int, offsetSeconds: Double): List<SpokenWord> {
        if (chunk.words.isEmpty()) return emptyList()
        val times = if (chunk.aligned && sampleRate > 0 && samples > 0 && durations.size == chunk.tokenCount && durations.size >= 2) {
            tokenTimes(durations, samples, sampleRate)
        } else null
        val seconds = if (times == null) proportional(chunk.words, if (sampleRate > 0) samples.toDouble() / sampleRate else 0.0) else aligned(chunk, times)

        var previous = jsRound(offsetSeconds * 1000)
        return chunk.words.mapIndexed { w, word ->
            val startMs = max(previous, jsRound((offsetSeconds + seconds.first[w]) * 1000))
            val endMs = max(startMs, jsRound((offsetSeconds + seconds.second[w]) * 1000))
            previous = endMs
            SpokenWord(word.start, word.end, startMs, endMs)
        }
    }

    /** Each token's start and end in seconds: frames rounded half to even, scaled to fill the chunk. */
    fun tokenTimes(durations: FloatArray, samples: Int, sampleRate: Int): Pair<DoubleArray, DoubleArray>? {
        var units = DoubleArray(durations.size) { max(0.0, roundHalfToEven(durations[it].toDouble().takeIf(Double::isFinite) ?: 0.0)) }
        var total = units.sum()
        if (total <= 0) {
            units = DoubleArray(durations.size) { max(0.0, durations[it].toDouble().takeIf(Double::isFinite) ?: 0.0) }
            total = units.sum()
            if (total <= 0) return null
        }
        val secondsPerUnit = samples.toDouble() / sampleRate / total
        val start = DoubleArray(units.size)
        val end = DoubleArray(units.size)
        var at = 0.0
        for (i in units.indices) {
            start[i] = at
            at += units[i] * secondsPerUnit
            end[i] = at
        }
        return start to end
    }

    private fun aligned(chunk: PlannedChunk, times: Pair<DoubleArray, DoubleArray>): Pair<DoubleArray, DoubleArray> {
        val (tokenStart, tokenEnd) = times
        val words = chunk.words
        val start = DoubleArray(words.size)
        val end = DoubleArray(words.size)
        for ((w, word) in words.withIndex()) {
            if (word.first != -1 && word.last != -1) {
                start[w] = tokenStart[word.first]
                end[w] = tokenEnd[word.last]
            }
        }
        for ((w, word) in words.withIndex()) {
            if (word.first != -1) continue
            if (word.punct != -1) {
                start[w] = tokenStart[word.punct]
                end[w] = tokenEnd[word.punct]
                continue
            }
            var previous = w - 1
            while (previous >= 0 && words[previous].last == -1) previous--
            var next = w + 1
            while (next < words.size && words[next].first == -1) next++
            val left = if (previous >= 0) end[previous] else tokenStart[chunk.firstPhoneme]
            val right = if (next < words.size) start[next] else tokenEnd[chunk.lastPhoneme]
            start[w] = (left + right) * 0.5
            end[w] = start[w]
        }
        return start to end
    }

    /** Without usable durations, words share the chunk in proportion to their length. */
    private fun proportional(words: List<PlannedWord>, seconds: Double): Pair<DoubleArray, DoubleArray> {
        val weights = words.map { max(1, it.end - it.start).toDouble() }
        val total = weights.sum()
        val start = DoubleArray(words.size)
        val end = DoubleArray(words.size)
        var at = 0.0
        for (w in words.indices) {
            start[w] = at
            at += seconds * weights[w] / total
            end[w] = at
        }
        return start to end
    }

    fun roundHalfToEven(value: Double): Double {
        val floor = floor(value)
        val diff = value - floor
        return when {
            diff < 0.5 -> floor
            diff > 0.5 -> floor + 1
            floor % 2 == 0.0 -> floor
            else -> floor + 1
        }
    }

    /** JavaScript's Math.round: halves round up. */
    private fun jsRound(value: Double): Long = floor(value + 0.5).roundToLong()
}
