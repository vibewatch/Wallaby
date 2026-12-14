package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.api.Annotation
import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.DailyReview
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.LibraryTag
import com.vibewatch.wallaby.core.api.OverviewSpeech
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.json
import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import com.vibewatch.wallaby.core.widget.LastListen
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.serializer
import okio.FileSystem
import okio.Path

/** Encrypts what is stored offline: a Keystore key on Android; iOS encrypts the files itself (Data Protection). */
interface Sealer {
    fun seal(bytes: ByteArray): ByteArray
    fun open(bytes: ByteArray): ByteArray

    object None : Sealer {
        override fun seal(bytes: ByteArray) = bytes
        override fun open(bytes: ByteArray) = bytes
    }
}

/** A change made while offline, replayed in order once the instance can be reached. */
@Serializable
sealed class Change {
    @Serializable @SerialName("update")
    data class Update(val entryId: String, val archived: Boolean? = null, val starred: Boolean? = null, val tags: List<String>? = null) : Change()

    @Serializable @SerialName("progress")
    data class Progress(val entryId: String, val fraction: Double? = null, val paragraph: Int? = null) : Change()

    @Serializable @SerialName("enqueue")
    data class Enqueue(val entryId: String? = null, val artifactId: String? = null, val next: Boolean = false) : Change()

    @Serializable @SerialName("dequeue")
    data class Dequeue(val itemId: String) : Change()

    @Serializable @SerialName("delete")
    data class Delete(val entryId: String) : Change()

    /** A highlight made offline, shown at once as [localId] until the instance gives it its own id. */
    @Serializable @SerialName("addAnnotation")
    data class AddAnnotation(val localId: String, val entryId: String, val quote: String, val prefix: String? = null, val suffix: String? = null, val text: String? = null) : Change()

    @Serializable @SerialName("editAnnotation")
    data class EditAnnotation(val annotationId: String, val entryId: String, val text: String) : Change()

    @Serializable @SerialName("deleteAnnotation")
    data class DeleteAnnotation(val annotationId: String, val entryId: String) : Change()

    /** An answer in the day's highlight review: `remembered` or `again`. */
    @Serializable @SerialName("review")
    data class Review(val annotationId: String, val result: String) : Change()

    /** The highlight this change is about, if any. */
    internal val highlightId: String?
        get() = when (this) {
            is AddAnnotation -> localId
            is EditAnnotation -> annotationId
            is DeleteAnnotation -> annotationId
            else -> null
        }

    /** This change with the highlight [from] (a local id) renamed to [to] (the instance's id). */
    internal fun renamed(from: String, to: String): Change = when {
        this is EditAnnotation && annotationId == from -> copy(annotationId = to)
        this is DeleteAnnotation && annotationId == from -> copy(annotationId = to)
        else -> this
    }
}

/** Highlights that could not be saved when replayed (the article's text changed), by article, to tell the reader. */
@Serializable
internal data class SyncNotes(val unsynced: Map<String, List<String>> = emptyMap(), val serverIds: Map<String, String> = emptyMap())

@Serializable
data class StoredPlan(val page: SpeechPlanPage, val etag: String? = null)

@Serializable
data class StoredOverview(val speech: OverviewSpeech, val etag: String? = null)

@Serializable
internal data class StoredItem(val bytes: Long, val usedAt: Long, val savedAt: Long)

@Serializable
internal data class StoreIndex(val items: Map<String, StoredItem> = emptyMap())

/**
 * Articles, their speech plans, the listen queue, and pending changes, kept on the phone so the
 * library can be read and heard without a connection. Files are sealed with [sealer]; the whole
 * store stays under [limitBytes], dropping the least recently used articles (queued ones last).
 */
class OfflineStore(
    private val files: FileSystem,
    private val root: Path,
    private val sealer: Sealer,
    var limitBytes: Long = DEFAULT_LIMIT,
    private val now: () -> Long,
) {
    private var index: StoreIndex = read(root / "index", StoreIndex.serializer()) ?: StoreIndex()

    init {
        files.createDirectories(root)
    }

    // Articles

    fun entry(id: String): Entry? = read(entryPath(id), Entry.serializer())?.also { touch(key(id)) }

    fun hasEntry(id: String): Boolean = files.exists(entryPath(id))

    fun putEntry(entry: Entry) {
        val stored = if (entry.content == null) entry(entry.id)?.let { entry.copy(content = it.content) } ?: entry else entry
        write(entryPath(entry.id), Entry.serializer(), stored, key(entry.id))
    }

    /** The articles kept offline, most recently used first, without their text. */
    fun entries(): List<Entry> = index.items.entries
        .filter { it.key.startsWith("entry:") }
        .sortedByDescending { it.value.usedAt }
        .mapNotNull { read(entryPath(it.key.removePrefix("entry:")), Entry.serializer())?.copy(content = null) }

    /** Whether the article's text was saved within [maxAgeMs]; older copies are fetched again. */
    fun isFresh(id: String, maxAgeMs: Long): Boolean = index.items[key(id)]?.let { now() - it.savedAt < maxAgeMs } == true && entry(id)?.content != null

    fun removeEntry(id: String) {
        files.delete(entryPath(id))
        files.list(root).filter { it.name.startsWith("plan-${safe(id)}-") }.forEach { files.delete(it) }
        files.delete(textPath(id))
        files.delete(notesPath(id))
        update { it.copy(items = it.items - key(id)) }
    }

    // Speech

    fun plan(entryId: String, voice: String): StoredPlan? = read(planPath(entryId, voice), StoredPlan.serializer())

    fun putPlan(entryId: String, voice: String, plan: StoredPlan) {
        write(planPath(entryId, voice), StoredPlan.serializer(), plan, key(entryId))
    }

    fun overview(artifactId: String): StoredOverview? = read(root / "overview-${safe(artifactId)}", StoredOverview.serializer())

    fun putOverview(artifactId: String, overview: StoredOverview) {
        write(root / "overview-${safe(artifactId)}", StoredOverview.serializer(), overview, "overview:$artifactId")
    }

    // Queue and changes

    fun queue(): List<QueueItem>? = read(root / "queue", ListSerializer(QueueItem.serializer()))

    fun putQueue(items: List<QueueItem>) = write(root / "queue", ListSerializer(QueueItem.serializer()), items, null)

    fun changes(): List<Change> = read(root / "changes", ListSerializer(Change.serializer())).orEmpty()

    /** Adds a change, folding it into an earlier one for the same article where that is the same thing. */
    fun addChange(change: Change) {
        val pending = changes().toMutableList()
        val folded = when (change) {
            is Change.Progress -> pending.indexOfLast { it is Change.Progress && it.entryId == change.entryId }.takeIf { it >= 0 }?.let { at ->
                val earlier = pending[at] as Change.Progress
                pending[at] = Change.Progress(
                    change.entryId,
                    listOfNotNull(earlier.fraction, change.fraction).maxOrNull(),
                    change.paragraph ?: earlier.paragraph,
                )
                true
            } ?: false
            is Change.Update -> pending.indexOfLast { it is Change.Update && it.entryId == change.entryId }.takeIf { it == pending.lastIndex && it >= 0 }?.let { at ->
                val earlier = pending[at] as Change.Update
                pending[at] = Change.Update(change.entryId, change.archived ?: earlier.archived, change.starred ?: earlier.starred, change.tags ?: earlier.tags)
                true
            } ?: false
            is Change.EditAnnotation -> {
                val added = pending.indexOfFirst { it is Change.AddAnnotation && it.localId == change.annotationId }
                val edited = pending.indexOfLast { it is Change.EditAnnotation && it.annotationId == change.annotationId }
                when {
                    added >= 0 -> { pending[added] = (pending[added] as Change.AddAnnotation).copy(text = change.text); true }
                    edited >= 0 -> { pending[edited] = change; true }
                    else -> false
                }
            }
            is Change.DeleteAnnotation -> {
                val neverSent = pending.any { it is Change.AddAnnotation && it.localId == change.annotationId }
                pending.removeAll { it.highlightId == change.annotationId && it !is Change.DeleteAnnotation }
                // A highlight made and removed offline never reaches the instance at all.
                neverSent
            }
            else -> false
        }
        if (!folded) pending += change
        putChanges(pending)
    }

    fun putChanges(changes: List<Change>) = write(root / "changes", ListSerializer(Change.serializer()), changes, null)

    // Tags

    /** The reader's tags as last seen, to choose from offline. */
    fun tags(): List<LibraryTag>? = read(root / "tags", ListSerializer(LibraryTag.serializer()))

    fun putTags(tags: List<LibraryTag>) = write(root / "tags", ListSerializer(LibraryTag.serializer()), tags, null)

    /** The day's highlight review as last seen, for offline. */
    /** The latest daily briefing, for the widgets when the instance can't be reached. */
    fun briefing(): Briefing? = read(root / "briefing", Briefing.serializer())

    fun putBriefing(briefing: Briefing) = write(root / "briefing", Briefing.serializer(), briefing, null)

    /** What was played last and how far, for the Continue listening widget. */
    fun lastListen(): LastListen? = read(root / "last-listen", LastListen.serializer())

    fun putLastListen(last: LastListen) = write(root / "last-listen", LastListen.serializer(), last, null)

    fun review(): DailyReview? = read(root / "review", DailyReview.serializer())

    fun putReview(review: DailyReview) = write(root / "review", DailyReview.serializer(), review, null)

    // Text and highlights

    /** The article's readable paragraphs (the instance's split), for the text view offline. */
    fun paragraphs(entryId: String): List<String>? = read(textPath(entryId), ListSerializer(String.serializer()))

    fun putParagraphs(entryId: String, paragraphs: List<String>) = write(textPath(entryId), ListSerializer(String.serializer()), paragraphs, key(entryId))

    /** The article's highlights as last seen, with ones made offline applied. */
    fun annotations(entryId: String): List<Annotation>? = read(notesPath(entryId), ListSerializer(Annotation.serializer()))

    fun putAnnotations(entryId: String, annotations: List<Annotation>) = write(notesPath(entryId), ListSerializer(Annotation.serializer()), annotations, key(entryId))

    internal fun syncNotes(): SyncNotes = read(root / "sync-notes", SyncNotes.serializer()) ?: SyncNotes()

    internal fun putSyncNotes(notes: SyncNotes) = write(root / "sync-notes", SyncNotes.serializer(), notes, null)

    // Space

    fun usedBytes(): Long = index.items.values.sumOf { it.bytes }

    /**
     * Drops the least recently used articles until the store fits; articles in [keep] (the listen
     * queue) go last.
     */
    fun evict(keep: Set<String> = emptySet()) {
        var used = usedBytes()
        if (used <= limitBytes) return
        val candidates = index.items.entries
            .sortedWith(compareBy<Map.Entry<String, StoredItem>> { it.key.removePrefix("entry:") in keep }.thenBy { it.value.usedAt })
        for ((key, item) in candidates) {
            if (used <= limitBytes) break
            when {
                key.startsWith("entry:") -> removeEntry(key.removePrefix("entry:"))
                key.startsWith("overview:") -> {
                    files.delete(root / "overview-${safe(key.removePrefix("overview:"))}")
                    update { it.copy(items = it.items - key) }
                }
            }
            used -= item.bytes
        }
    }

    /** Forgets everything: on disconnect, or from Settings. */
    fun clear() {
        // Background work may still be writing a file: what it adds is deleted on the next try.
        for (attempt in 1..3) {
            try {
                files.deleteRecursively(root)
                break
            } catch (error: okio.IOException) {
                if (attempt == 3) throw error
            }
        }
        files.createDirectories(root)
        index = StoreIndex()
    }

    // Files

    private fun key(entryId: String) = "entry:$entryId"
    private fun entryPath(id: String) = root / "entry-${safe(id)}"
    private fun textPath(id: String) = root / "text-${safe(id)}"
    private fun notesPath(id: String) = root / "notes-${safe(id)}"
    private fun planPath(entryId: String, voice: String) = root / "plan-${safe(entryId)}-${safe(voice)}"

    private fun touch(key: String) {
        val item = index.items[key] ?: return
        update { it.copy(items = it.items + (key to item.copy(usedAt = now()))) }
    }

    private fun <T> read(path: Path, serializer: KSerializer<T>): T? {
        if (!files.exists(path)) return null
        return runCatching {
            val bytes = files.read(path) { readByteArray() }
            json.decodeFromString(serializer, sealer.open(bytes).decodeToString())
        }.getOrNull()
    }

    /** Writes [value]; with a [key], its size counts towards that article's share of the store. */
    private fun <T> write(path: Path, serializer: KSerializer<T>, value: T, key: String?) {
        val sealed = sealer.seal(json.encodeToString(serializer, value).encodeToByteArray())
        val previous = if (files.exists(path)) files.metadata(path).size ?: 0 else 0
        val temporary = path.parent!! / "${path.name}.tmp"
        files.write(temporary) { write(sealed) }
        files.atomicMove(temporary, path)
        if (key != null) {
            val at = now()
            update { current ->
                val item = current.items[key]
                val bytes = (item?.bytes ?: 0) - previous + sealed.size
                current.copy(items = current.items + (key to StoredItem(bytes.coerceAtLeast(0), at, at)))
            }
        }
    }

    private fun update(change: (StoreIndex) -> StoreIndex) {
        index = change(index)
        val sealed = sealer.seal(json.encodeToString(StoreIndex.serializer(), index).encodeToByteArray())
        val temporary = root / "index.tmp"
        files.write(temporary) { write(sealed) }
        files.atomicMove(temporary, root / "index")
    }

    private fun safe(value: String): String = buildString { value.forEach { if (it.isLetterOrDigit() || it == '_' || it == '-') append(it) else append('~').append(it.code.toString(16)) } }

    companion object {
        const val DEFAULT_LIMIT = 500L * 1024 * 1024
    }
}

private fun <T> ListSerializer(element: KSerializer<T>) = kotlinx.serialization.builtins.ListSerializer(element)
