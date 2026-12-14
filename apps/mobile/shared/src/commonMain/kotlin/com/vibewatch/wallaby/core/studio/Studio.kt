package com.vibewatch.wallaby.core.studio

import com.vibewatch.wallaby.core.api.Artifact
import com.vibewatch.wallaby.core.api.json
import kotlinx.serialization.Serializable

/** An article's summary, as Studio writes it. */
@Serializable
data class Summary(val tldr: String = "", val keyPoints: List<String> = emptyList(), val questions: List<String> = emptyList()) {
    companion object {
        fun of(artifact: Artifact): Summary? = artifact.takeIf { it.ready && it.kind == "summary" }?.content
            ?.let { runCatching { json.decodeFromJsonElement(serializer(), it) }.getOrNull() }
            ?.takeIf { it.tldr.isNotBlank() }
    }
}

/** An article translated paragraph by paragraph, lined up with its paragraphs. */
@Serializable
data class Translation(val language: String = "", val paragraphs: List<String> = emptyList()) {
    companion object {
        fun of(artifact: Artifact): Translation? = artifact.takeIf { it.ready && it.kind == "translation" }?.content
            ?.let { runCatching { json.decodeFromJsonElement(serializer(), it) }.getOrNull() }
    }
}

/** What Studio features cost, in credits, as the instance's plans set them (docs/user-guide/studio.md). */
object StudioCredits {
    const val SUMMARY = 3
    const val ASK = 2
    const val AUDIO_OVERVIEW = 20

    /** Translations are priced by length: 2 credits per 5,000 characters, at least 2. */
    fun translation(characters: Int): Int = maxOf(2, ((characters + 4_999) / 5_000) * 2)
}
