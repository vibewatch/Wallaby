package com.vibewatch.wallaby.core.speech

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/** The voice model these plans are for; the server names the one its plans were made with. */
const val VOICE_MODEL = "paradee-8m-v1.3"

/**
 * One spoken word: its UTF-16 offsets in the paragraph, the first and last model token it is
 * spoken in (-1 when unvoiced), and the punctuation token that times an unvoiced word (-1 for none).
 * On the wire it is `[start, end, first, last, punct]`.
 */
@Serializable(with = PlannedWordSerializer::class)
data class PlannedWord(val start: Int, val end: Int, val first: Int, val last: Int, val punct: Int)

/**
 * A sentence-sized chunk of a paragraph: one model call per row of [inputs] (token ids, boundary
 * tokens included; token indices count across rows), and its words. When [aligned] is false the
 * words could not be matched to tokens and are timed in proportion to their length.
 */
@Serializable
class PlannedChunk(
    val start: Int,
    val end: Int,
    val inputs: List<LongArray>,
    val aligned: Boolean,
    val words: List<PlannedWord>,
    /** The first and last phoneme tokens. */
    val edges: List<Int>,
) {
    val tokenCount: Int get() = inputs.sumOf { it.size }
    val firstPhoneme: Int get() = edges.getOrElse(0) { 0 }
    val lastPhoneme: Int get() = edges.getOrElse(1) { 0 }
}

/**
 * A paragraph and its chunks. [voice] is set when the paragraph has its own speaker (an audio
 * overview's turns); otherwise the page's voice reads it.
 */
@Serializable
class PlannedParagraph(val index: Int, val text: String, val chunks: List<PlannedChunk>, val voice: Voice? = null)

@Serializable
data class Voice(val id: String, val index: Int)

/** A page of an article's speech plan, from `GET /api/entries/{id}/speech` (docs/API.md). */
@Serializable
class SpeechPlanPage(
    val model: String = "",
    val voice: Voice,
    val sampleRate: Int = 24_000,
    val paragraphCount: Int,
    val from: Int = 0,
    val paragraphs: List<PlannedParagraph>,
)

internal object PlannedWordSerializer : KSerializer<PlannedWord> {
    private val delegate = kotlinx.serialization.builtins.IntArraySerializer()
    override val descriptor: SerialDescriptor = delegate.descriptor
    override fun serialize(encoder: Encoder, value: PlannedWord) =
        encoder.encodeSerializableValue(delegate, intArrayOf(value.start, value.end, value.first, value.last, value.punct))
    override fun deserialize(decoder: Decoder): PlannedWord {
        val values = decoder.decodeSerializableValue(delegate)
        require(values.size == 5) { "A planned word has five numbers" }
        return PlannedWord(values[0], values[1], values[2], values[3], values[4])
    }
}
