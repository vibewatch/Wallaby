package com.vibewatch.wallaby.speech

import org.json.JSONArray
import org.json.JSONObject

/** The voice model these plans are for; the server names the one its plans were made with. */
const val VOICE_MODEL = "paradee-8m-v1.3"

/**
 * One spoken word: its UTF-16 offsets in the paragraph, the first and last model token it is
 * spoken in (-1 when unvoiced), and the punctuation token that times an unvoiced word (-1 for none).
 */
data class PlannedWord(val start: Int, val end: Int, val first: Int, val last: Int, val punct: Int)

/**
 * A sentence-sized chunk of a paragraph: one model call per row of [inputs] (token ids, boundary
 * tokens included; token indices count across rows), and its words. When [aligned] is false the
 * words could not be matched to tokens and are timed in proportion to their length.
 */
class PlannedChunk(
    val start: Int,
    val end: Int,
    val inputs: List<LongArray>,
    val aligned: Boolean,
    val words: List<PlannedWord>,
    val firstPhoneme: Int,
    val lastPhoneme: Int,
) {
    val tokenCount: Int get() = inputs.sumOf { it.size }
}

class PlannedParagraph(val index: Int, val text: String, val chunks: List<PlannedChunk>)

data class Voice(val id: String, val index: Int)

/** A page of an article's speech plan, from `GET /api/entries/{id}/speech` (docs/API.md). */
class SpeechPlanPage(
    val model: String,
    val voice: Voice,
    val sampleRate: Int,
    val paragraphCount: Int,
    val from: Int,
    val paragraphs: List<PlannedParagraph>,
)

fun speechPlanFrom(json: JSONObject): SpeechPlanPage {
    val voice = json.getJSONObject("voice")
    return SpeechPlanPage(
        model = json.optString("model"),
        voice = Voice(voice.getString("id"), voice.getInt("index")),
        sampleRate = json.optInt("sampleRate", 24_000),
        paragraphCount = json.getInt("paragraphCount"),
        from = json.optInt("from"),
        paragraphs = json.getJSONArray("paragraphs").objects().map(::paragraphFrom),
    )
}

/** A paragraph as the server plans it; also the test fixture's format. */
fun paragraphFrom(json: JSONObject) = PlannedParagraph(
    index = json.getInt("index"),
    text = json.getString("text"),
    chunks = json.getJSONArray("chunks").objects().map { chunk ->
        val edges = chunk.getJSONArray("edges")
        PlannedChunk(
            start = chunk.getInt("start"),
            end = chunk.getInt("end"),
            inputs = chunk.getJSONArray("inputs").arrays().map { row -> LongArray(row.length()) { row.getLong(it) } },
            aligned = chunk.getBoolean("aligned"),
            words = chunk.getJSONArray("words").arrays().map { PlannedWord(it.getInt(0), it.getInt(1), it.getInt(2), it.getInt(3), it.getInt(4)) },
            firstPhoneme = edges.getInt(0),
            lastPhoneme = edges.getInt(1),
        )
    },
)

private fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }
private fun JSONArray.arrays(): List<JSONArray> = List(length()) { getJSONArray(it) }
