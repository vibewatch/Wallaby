package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.api.OverviewSpeech
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.PlannedParagraph
import com.vibewatch.wallaby.core.speech.SpeechPlanPage

/**
 * An audio overview as a speech plan: each turn is a paragraph read by its speaker's voice (host
 * af_heart, guest bm_fable, as on the web), so the narrator plays it like an article. The reader's
 * chosen voice does not apply.
 */
fun overviewPlans(speech: OverviewSpeech): PlanSource {
    val paragraphs = speech.turns.sortedBy { it.index }.mapIndexed { index, turn ->
        PlannedParagraph(index, turn.paragraph.text, turn.paragraph.chunks, turn.voice)
    }
    val page = SpeechPlanPage(speech.model, speech.voices.host, speech.sampleRate, paragraphs.size, 0, paragraphs)
    return PlanSource { _, _ -> page }
}
