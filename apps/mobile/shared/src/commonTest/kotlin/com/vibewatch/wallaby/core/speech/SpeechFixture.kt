package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.json
import kotlinx.serialization.Serializable

/**
 * [SPEECH_FIXTURE_JSON], written by `npm run tts:mobile-fixture -w @wallaby/web`: a paragraph
 * planned by the server, with the duration frames, sample counts, and word times the same model
 * gives in the browser.
 */
object SpeechFixture {
    @Serializable class BrowserChunk(val samples: Int, val durations: FloatArray, val words: List<List<Long>>)
    @Serializable class Case(val voice: Voice, val paragraph: PlannedParagraph, val browser: List<BrowserChunk>)
    @Serializable private class Data(val sampleRate: Int, val cases: List<Case>)

    private val data = json.decodeFromString<Data>(SPEECH_FIXTURE_JSON)
    val sampleRate: Int = data.sampleRate
    val cases: List<Case> = data.cases
}
