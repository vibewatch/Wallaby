package com.vibewatch.wallaby.speech

import org.json.JSONObject

/**
 * `resources/speech/fixture.json`, written by `npm run tts:android-fixture -w @wallaby/web`: a
 * paragraph planned by the server, with the duration frames, sample counts, and word times the
 * same model gives in the browser.
 */
object SpeechFixture {
    class BrowserChunk(val samples: Int, val durations: FloatArray, val words: List<List<Long>>)
    class Case(val voice: Voice, val paragraph: PlannedParagraph, val browser: List<BrowserChunk>)

    private val json = JSONObject(SpeechFixture::class.java.getResource("/speech/fixture.json")!!.readText())
    val sampleRate: Int = json.getInt("sampleRate")
    val cases: List<Case> = List(json.getJSONArray("cases").length()) { i ->
        val case = json.getJSONArray("cases").getJSONObject(i)
        val voice = case.getJSONObject("voice")
        val browser = case.getJSONArray("browser")
        Case(
            Voice(voice.getString("id"), voice.getInt("index")),
            paragraphFrom(case.getJSONObject("paragraph")),
            List(browser.length()) { c ->
                val chunk = browser.getJSONObject(c)
                val durations = chunk.getJSONArray("durations")
                val words = chunk.getJSONArray("words")
                BrowserChunk(
                    chunk.getInt("samples"),
                    FloatArray(durations.length()) { durations.getDouble(it).toFloat() },
                    List(words.length()) { w -> words.getJSONArray(w).let { word -> List(4) { word.getLong(it) } } },
                )
            },
        )
    }
}
