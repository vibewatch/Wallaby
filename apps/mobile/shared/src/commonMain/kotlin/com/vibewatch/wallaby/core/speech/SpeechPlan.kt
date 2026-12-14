package com.vibewatch.wallaby.core.speech

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/** The English voice model, shipped in the app; the server names the one its plans were made with. */
const val VOICE_MODEL = "paradee-8m-v1.3"

/** The Chinese voice model (Kokoro-82M v1.1-zh, int8), downloaded on first use. */
const val CHINESE_VOICE_MODEL = "kokoro-82m-v1.1-zh-int8"

/** The models this app can run. */
val SPEECH_MODELS = setOf(VOICE_MODEL, CHINESE_VOICE_MODEL)

/** `en` or `zh` when the natural voice speaks an article's language, as the server decides; null otherwise. */
fun speechLanguageOf(language: String?): String? {
    val tag = language?.trim()?.lowercase().orEmpty()
    return when {
        tag.isEmpty() || tag.startsWith("en") -> "en"
        tag == "zh" || tag.startsWith("zh-") || tag.startsWith("zh_") || tag == "cmn" || tag.startsWith("cmn-") -> "zh"
        else -> null
    }
}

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

/** A file the device fetches from the instance before it can speak: a path there, its size, and its SHA-256. */
@Serializable
class ModelFile(val url: String, val sha256: String, val bytes: Long)

/** The files of a downloaded model: the network and the chosen voice's style table. */
@Serializable
class ModelDownload(val model: ModelFile, val voice: ModelFile)

/** A page of an article's speech plan, from `GET /api/entries/{id}/speech` (docs/reference/api.md). */
@Serializable
class SpeechPlanPage(
    val model: String = "",
    val voice: Voice,
    val sampleRate: Int = 24_000,
    val paragraphCount: Int,
    val from: Int = 0,
    val paragraphs: List<PlannedParagraph>,
    /** `en` or `zh`: which voices apply. */
    val language: String = "en",
    /** Set when the model is not part of the app. */
    val download: ModelDownload? = null,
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
