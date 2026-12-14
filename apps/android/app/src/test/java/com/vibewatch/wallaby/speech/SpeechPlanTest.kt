package com.vibewatch.wallaby.speech

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class SpeechPlanTest {
    @Test fun `reads a page of the server's speech plan`() {
        val page = speechPlanFrom(JSONObject("""{"entryId":"e1","model":"paradee-8m-v1.3","voice":{"id":"bf_isabella","index":2},
            "voices":["af_heart"],"sampleRate":24000,"paragraphCount":7,"from":4,"paragraphs":[{"index":4,"text":"— Hi",
            "chunks":[{"start":0,"end":4,"inputs":[[0,50,0]],"aligned":false,"words":[[0,1,-1,-1,-1],[2,4,-1,-1,-1]],"edges":[0,2]}]}]}"""))
        assertEquals(VOICE_MODEL, page.model)
        assertEquals(Voice("bf_isabella", 2), page.voice)
        assertEquals(7, page.paragraphCount)
        val chunk = page.paragraphs.single().chunks.single()
        assertEquals(listOf(0L, 50L, 0L), chunk.inputs.single().toList())
        assertEquals(3, chunk.tokenCount)
        assertFalse(chunk.aligned)
        assertEquals(PlannedWord(2, 4, -1, -1, -1), chunk.words[1])
    }
}
