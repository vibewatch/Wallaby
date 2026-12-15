package com.vibewatch.wallaby.core.api

import com.vibewatch.wallaby.core.speech.PlannedParagraph
import com.vibewatch.wallaby.core.speech.Voice
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** A Studio artifact: a summary, document, audio overview script, translation, or illustration. */
@Serializable
data class Artifact(
    val id: String,
    val kind: String,
    val status: String,
    val title: String? = null,
    val entryId: String? = null,
    val notebookId: String? = null,
    val content: JsonElement? = null,
    val error: String? = null,
    val credits: Int = 0,
    val createdAt: String = "",
) {
    val ready: Boolean get() = status == "ready"
    val pending: Boolean get() = status == "queued" || status == "running"
}

/** An article or an audio overview waiting in the listen queue, shared with the web app. */
@Serializable
data class QueueItem(
    val id: String,
    val position: Double = 0.0,
    val addedAt: String = "",
    val entry: Entry? = null,
    val artifact: Artifact? = null,
)

@Serializable
internal data class QueueList(val items: List<QueueItem>)

@Serializable
internal data class QueueAdd(val entryId: String? = null, val artifactId: String? = null, val at: String? = null)

@Serializable
internal data class QueueBulk(val view: String, val tag: String? = null, val limit: Int? = null)

@Serializable
internal data class QueueBulkResult(val added: Int = 0, val items: List<QueueItem> = emptyList())

@Serializable
internal data class QueueMove(val index: Int)

@Serializable
data class BriefingSource(val kind: String = "recent", val tag: String? = null, val limit: Int? = null)

@Serializable
data class BriefingSettings(
    val enabled: Boolean = false,
    val time: String = "06:30",
    val timezone: String = "UTC",
    val source: BriefingSource = BriefingSource(),
    val length: Int = 10,
)

/** Highlight review: a few old highlights each day, and whether the briefing closes with them. */
@Serializable
data class ReviewSettings(val enabled: Boolean = true, val perDay: Int = 5, val inBriefing: Boolean = false)

/** The reader's settings that the apps show; the same ones as on the web's Settings page. */
@Serializable
data class Preferences(
    val autoArchiveListened: Boolean = false,
    val briefing: BriefingSettings = BriefingSettings(),
    val review: ReviewSettings = ReviewSettings(),
    val usageMetrics: Boolean = true,
    val translationLanguage: String = "zh-CN",
)

@Serializable
data class PreferenceChanges(
    val autoArchiveListened: Boolean? = null,
    val briefing: BriefingSettings? = null,
    val review: ReviewSettings? = null,
    val usageMetrics: Boolean? = null,
    val translationLanguage: String? = null,
)

@Serializable
data class ReviewEntry(val id: String, val title: String = "", val url: String = "", val domain: String? = null)

/** An old highlight due for review, with its article and the paragraph to open it at. */
@Serializable
data class ReviewItem(val annotation: Annotation, val entry: ReviewEntry, val paragraph: Int? = null)

/** The day's highlight review: [items] are due now, up to [perDay] less the [reviewed] ones. */
@Serializable
data class DailyReview(val enabled: Boolean = true, val perDay: Int = 5, val reviewed: Int = 0, val items: List<ReviewItem> = emptyList())

/** "Remembered" moves a highlight's next review further off; "again" brings it back tomorrow. */
enum class ReviewResult(val wire: String) { Remembered("remembered"), Again("again") }

@Serializable
internal data class ReviewAnswer(val result: String)

@Serializable
data class BriefingEntry(val id: String, val title: String = "")

/** Today's personal briefing: an audio overview of recent saves, made each morning. */
@Serializable
data class Briefing(
    val id: String,
    val date: String,
    val status: String,
    /** Why a skipped or failed briefing was not made: `no_new_articles`, `credits`, `plan`, `unavailable`, or a message. */
    val reason: String? = null,
    val minutes: Int = 0,
    val notebookId: String? = null,
    val artifactId: String? = null,
    val entries: List<BriefingEntry> = emptyList(),
    val createdAt: String = "",
)

@Serializable
internal data class LatestBriefing(val briefing: Briefing? = null)

@Serializable
data class OverviewTurn(val index: Int, val speaker: String, val voice: Voice, val paragraph: PlannedParagraph)

@Serializable
data class OverviewVoices(val host: Voice, val guest: Voice)

/** An audio overview's script, planned turn by turn for the two voices. */
@Serializable
data class OverviewSpeech(
    val artifactId: String,
    val model: String,
    val sampleRate: Int,
    val voices: OverviewVoices,
    val turns: List<OverviewTurn>,
)

@Serializable
data class FeatureAccess(val included: Boolean = false, val available: Boolean = false)

@Serializable
data class Credits(val monthly: Int = 0, val used: Int = 0, val left: Int = 0, val renewsAt: String? = null)

/** The reader's plan, credits, and which Studio features they can use now. */
@Serializable
data class AiStatus(val plan: String = "free", val status: String? = null, val credits: Credits = Credits(), val features: Map<String, FeatureAccess> = emptyMap()) {
    fun allows(feature: String): Boolean = features[feature]?.let { it.included && it.available } == true
}

@Serializable
data class CitedSource(val n: Int, val entryId: String, val title: String = "", val paragraph: Int? = null)

@Serializable
data class ThreadMessage(val id: String = "", val role: String, val content: String, val sources: List<CitedSource> = emptyList(), val createdAt: String = "")

/** One line of a streamed answer: `delta` text, `done` with the saved message, or `error` with a message. */
@Serializable
internal data class AskEvent(val type: String, val text: String? = null, val threadId: String? = null, val message: JsonElement? = null)

@Serializable
data class Thread(val threadId: String? = null, val messages: List<ThreadMessage> = emptyList())

/** What a question is about: one article, a notebook, or the whole library (optionally one tag). */
sealed class AskTarget {
    data class Article(val entryId: String) : AskTarget()
    data class Notebook(val notebookId: String) : AskTarget()
    data class Library(val tag: String? = null) : AskTarget()
}

@Serializable
data class AnnotationAnchor(val paragraph: Int, val start: Int, val end: Int)

@Serializable
data class Annotation(
    val id: String,
    val entryId: String,
    val text: String? = null,
    val quote: String = "",
    val anchors: List<AnnotationAnchor> = emptyList(),
    /** yellow, green, blue, pink, or purple. */
    val color: String = "yellow",
    val createdAt: String = "",
    val updatedAt: String = "",
    /** The article was fetched again and its current text no longer has the quote: listed, not marked. */
    val detached: Boolean = false,
) {
    /** The note, or null when there is none (the instance sends an empty one as ""). */
    val note: String? get() = text?.takeIf { it.isNotBlank() }
}

@Serializable
internal data class QuoteAnnotation(val quote: String, val prefix: String? = null, val suffix: String? = null, val text: String? = null)

@Serializable
internal data class AnnotationText(val text: String)

@Serializable
internal data class PassageRequest(val title: String, val author: String? = null, val passage: String, val note: String? = null, val page: Int? = null)

/** A paper book passages were added to (`GET /api/books`). */
@Serializable
data class Book(val id: String, val title: String, val author: String = "", val passages: Int = 0)

@Serializable
internal data class BookList(val items: List<Book>)

/** A passage added to [book], as the highlight it became. */
@Serializable
data class BookPassage(val book: Book, val annotation: Annotation)

@Serializable
data class UsageEvent(val kind: String, val entryId: String? = null, val value: Double? = null)

@Serializable
internal data class UsageReport(val events: List<UsageEvent>)

@Serializable
internal data class ArtifactRequest(val kind: String, val entryId: String? = null, val notebookId: String? = null, val language: String? = null, val regenerate: Boolean? = null)

@Serializable
internal data class ArtifactList(val items: List<Artifact>)

/** A response that may not have changed since the copy the app holds (`ETag` / `304`). */
sealed class Fetched<out T> {
    data class Fresh<T>(val value: T, val etag: String?) : Fetched<T>()
    data object NotModified : Fetched<Nothing>()
}

@Serializable
internal data class ParagraphList(val paragraphs: List<String>)

/** An article as [WallabyApi.offlineCopies] sends it: [entry] has no content, and [paragraphs] are null, when the phone's copy of the text is current. */
class OfflineCopy(val entry: Entry, val paragraphs: List<String>?, val annotations: List<Annotation>)

@Serializable
internal class OfflineExtras(val id: String, val paragraphs: List<String>? = null, val annotations: List<Annotation> = emptyList())

@Serializable
internal class OfflineExtrasPage(val items: List<OfflineExtras>)
