package com.vibewatch.wallaby.data

import org.json.JSONArray
import org.json.JSONObject

data class Entry(
    val id: String,
    val url: String,
    val title: String,
    val summary: String?,
    val domain: String?,
    val readingTime: Int,
    val previewImage: String?,
    val archived: Boolean,
    val starred: Boolean,
    val tags: List<String>,
    val readingProgress: Double,
    val extractionFailed: Boolean,
    val createdAt: String,
    val content: String? = null,
    /** When the site refused or no longer had the page, the Internet Archive capture it was saved from. */
    val snapshot: Snapshot? = null,
    val authors: List<String> = emptyList(),
    val publishedAt: String? = null,
)

data class Snapshot(val url: String, val capturedAt: String?)

data class EntryPage(val items: List<Entry>, val page: Int, val perPage: Int, val total: Int) {
    val hasMore: Boolean get() = page * perPage < total
}

/** The library views the API filters by, as named in the app. */
enum class LibraryView(val apiName: String, val label: String) {
    Unread("unread", "Unread"),
    Starred("starred", "Starred"),
    Archive("archive", "Archive"),
    All("all", "All"),
}

internal fun JSONObject.optNullableString(name: String): String? =
    if (isNull(name)) null else optString(name).takeIf { it.isNotEmpty() }

internal fun entryFrom(json: JSONObject): Entry = Entry(
    id = json.getString("id"),
    url = json.getString("url"),
    title = json.optString("title").ifBlank { json.getString("url") },
    summary = json.optNullableString("summary"),
    domain = json.optNullableString("domain"),
    readingTime = json.optInt("readingTime"),
    previewImage = json.optNullableString("previewImage"),
    archived = json.optBoolean("archived"),
    starred = json.optBoolean("starred"),
    tags = json.optJSONArray("tags")?.strings().orEmpty(),
    readingProgress = json.optDouble("readingProgress", 0.0).takeUnless { it.isNaN() } ?: 0.0,
    extractionFailed = json.optBoolean("extractionFailed"),
    createdAt = json.optString("createdAt"),
    content = json.optNullableString("content"),
    snapshot = json.optJSONObject("snapshot")?.let { snapshot ->
        snapshot.optNullableString("url")?.let { Snapshot(it, snapshot.optNullableString("capturedAt")) }
    },
    authors = json.optJSONArray("authors")?.strings().orEmpty().filter { it.isNotBlank() },
    publishedAt = json.optNullableString("publishedAt"),
)

internal fun pageFrom(json: JSONObject): EntryPage {
    val items = json.getJSONArray("items")
    return EntryPage(
        items = (0 until items.length()).map { entryFrom(items.getJSONObject(it)) },
        page = json.optInt("page", 1),
        perPage = json.optInt("perPage", items.length()),
        total = json.optInt("total", items.length()),
    )
}

internal fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
