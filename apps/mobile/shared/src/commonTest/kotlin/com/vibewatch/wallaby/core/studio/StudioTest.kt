package com.vibewatch.wallaby.core.studio

import com.vibewatch.wallaby.core.api.Artifact
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class StudioTest {
    @Test fun readsASummaryOnlyWhenItIsReady() {
        val content = Json.parseToJsonElement("""{"tldr":"Tides follow the Moon.","keyPoints":["Two a day"],"questions":["Why two?"],"extra":1}""")
        assertEquals(Summary("Tides follow the Moon.", listOf("Two a day"), listOf("Why two?")), Summary.of(Artifact("s1", "summary", "ready", content = content)))
        assertNull(Summary.of(Artifact("s1", "summary", "running")))
        assertNull(Summary.of(Artifact("s1", "summary", "ready", content = Json.parseToJsonElement("""{"oops":true}"""))))
    }

    @Test fun readsATranslation() {
        val content = Json.parseToJsonElement("""{"language":"zh-CN","paragraphs":["潮汐。","月亮。"]}""")
        assertEquals(listOf("潮汐。", "月亮。"), Translation.of(Artifact("t1", "translation", "ready", content = content))?.paragraphs)
    }

    @Test fun pricesTranslationsByLength() {
        assertEquals(2, StudioCredits.translation(100))
        assertEquals(2, StudioCredits.translation(5_000))
        assertEquals(4, StudioCredits.translation(5_001))
        assertEquals(8, StudioCredits.translation(19_000))
    }
}
