package com.vibewatch.wallaby.core.api

import kotlinx.serialization.Serializable

@Serializable
data class Entry(
    val id: String,
    val url: String,
    val title: String = "",
    val summary: String? = null,
    val domain: String? = null,
    val readingTime: Int = 0,
    val previewImage: String? = null,
    val archived: Boolean = false,
    val starred: Boolean = false,
    val tags: List<String> = emptyList(),
    val readingProgress: Double = 0.0,
    val extractionFailed: Boolean = false,
    val createdAt: String = "",
    val content: String? = null,
    /** When the site refused or no longer had the page, the Internet Archive capture it was saved from. */
    val snapshot: Snapshot? = null,
    val authors: List<String> = emptyList(),
    val publishedAt: String? = null,
    val language: String? = null,
    /** The paragraph the reader last listened to, to resume from. */
    val listenParagraph: Int? = null,
    /** Set for a YouTube video, saved as its transcript. */
    val video: EntryVideo? = null,
    /** A fingerprint of [content] as the instance sent it, for asking again without the same text. */
    val contentVersion: String? = null,
) {
    /** The title to show: the address when the page had none. */
    val displayTitle: String get() = title.ifBlank { url }

    /** "12:34 video" for a video, else how long it takes to read. */
    val lengthLabel: String? get() = video?.let { video -> video.seconds?.let { "${clockTime(it)} video" } ?: "Video" } ?: readingTimeLabel(readingTime)
}

@Serializable
data class EntryVideo(val id: String, val seconds: Int? = null)

/** 4:05, or 1:02:09. */
fun clockTime(seconds: Int): String {
    val rest = (seconds % 60).toString().padStart(2, '0')
    val minutes = (seconds % 3600) / 60
    return if (seconds >= 3600) "${seconds / 3600}:${minutes.toString().padStart(2, '0')}:$rest" else "$minutes:$rest"
}

@Serializable
data class Snapshot(val url: String, val capturedAt: String? = null)

@Serializable
data class EntryPage(
    val items: List<Entry>,
    val page: Int = 1,
    val perPage: Int = items.size,
    val total: Int = items.size,
    /** From the copy kept on the phone, because the instance could not be reached. */
    @kotlinx.serialization.Transient val offline: Boolean = false,
) {
    val hasMore: Boolean get() = page * perPage < total
}

/** An RSS or Atom subscription; [error] is the last check's failure, kept until a check succeeds. */
@Serializable
data class Feed(
    val id: String,
    val url: String,
    val siteUrl: String? = null,
    val title: String? = null,
    val tags: List<String> = emptyList(),
    val lastCheckedAt: String? = null,
    val error: String? = null,
    val failures: Int = 0,
) {
    val displayTitle: String get() = title?.takeIf { it.isNotBlank() } ?: siteUrl ?: url
}

@Serializable
internal data class FeedList(val items: List<Feed>)

@Serializable
internal data class FeedRequest(val url: String, val tags: List<String>? = null)

/** A subscription and whether it is new ([created] is false when the site was already followed). */
data class Subscribed(val feed: Feed, val created: Boolean)

/** A tag in the reader's library, with how many articles carry it. */
@Serializable
data class LibraryTag(val id: String = "", val label: String, val slug: String = "", val entryCount: Int = 0)

/** The library views the API filters by, as named in the app. */
enum class LibraryView(val apiName: String, val label: String) {
    Unread("unread", "Unread"),
    Starred("starred", "Starred"),
    Archive("archive", "Archive"),
    All("all", "All"),
}

/** How a library list is ordered (`sort`). */
enum class LibraryOrder(val apiName: String, val label: String) {
    Newest("newest", "Newest first"),
    Oldest("oldest", "Oldest first"),
    Shortest("shortest", "Shortest first"),
    Longest("longest", "Longest first"),
}

/** A reading-time filter (`minRead`, `maxRead`, in minutes at the reader's speed). */
enum class ReadingLength(val label: String, val minRead: Int?, val maxRead: Int?) {
    Quick("Under 5 min", null, 4),
    Medium("5–15 min", 5, 15),
    Long("Longer", 16, null),
    ;

    fun fits(minutes: Int): Boolean = minutes.coerceAtLeast(1).let { (minRead == null || it >= minRead) && (maxRead == null || it <= maxRead) }
}

@Serializable
internal data class ApiErrorBody(val error: ApiError? = null)

@Serializable
internal data class ApiError(val code: String? = null, val message: String? = null)

@Serializable
internal data class SaveRequest(val url: String, val tags: List<String>? = null)

@Serializable
internal data class EntryChanges(val archived: Boolean? = null, val starred: Boolean? = null, val addTags: List<String>? = null, val removeTags: List<String>? = null)

@Serializable
internal data class ProgressReport(val progress: Double? = null, val paragraph: Int? = null)

@Serializable
data class SaveResult(val entry: Entry, val created: Boolean)

/** "6 min read", or "1 h 20 min read" for long ones. */
fun readingTimeLabel(minutes: Int): String? = when {
    minutes <= 0 -> null
    minutes < 60 -> "$minutes min read"
    minutes % 60 == 0 -> "${minutes / 60} h read"
    else -> "${minutes / 60} h ${minutes % 60} min read"
}

@Serializable
internal data class ServiceStatus(val version: String = "unknown")
