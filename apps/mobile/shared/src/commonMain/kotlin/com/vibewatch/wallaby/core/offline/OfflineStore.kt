package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.library.Tags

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
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import okio.FileSystem
import okio.Path
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized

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
    data class Update(
        val entryId: String,
        val archived: Boolean? = null,
        val starred: Boolean? = null,
        /** Tags added and removed, not the whole list, so tags another device added meanwhile stay. */
        val addTags: List<String> = emptyList(),
        val removeTags: List<String> = emptyList(),
    ) : Change()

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

    /** A link saved with no connection, with the tags chosen for it; sent like any other save. */
    @Serializable @SerialName("save")
    data class Save(val url: String, val tags: List<String> = emptyList()) : Change()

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
internal data class SyncNotes(
    val unsynced: Map<String, List<String>> = emptyMap(),
    val serverIds: Map<String, String> = emptyMap(),
    val refusedLinks: List<RefusedLink> = emptyList(),
    /** When the oldest change still waiting was made. */
    val pendingSince: Long? = null,
    /** The last time a change could not be sent, kept until one is. */
    val failure: SyncFailure? = null,
)

/**
 * A change the instance failed on ([status] 0: it could not be reached), [attempts] times in a row.
 * [change] tells the same change apart from others without keeping its content.
 */
@Serializable
internal data class SyncFailure(val change: String, val kind: String, val status: Int, val reason: String, val requestId: String?, val attempts: Int, val at: Long)

/** A link saved offline that the instance would not save once it was sent, and the instance's reason. */
@Serializable
data class RefusedLink(val url: String, val reason: String)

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
    private var index: StoreIndex = StoreIndex()

    init {
        files.createDirectories(root)
        val indexPath = root / "index"
        val kept = read(indexPath, StoreIndex.serializer())
        if (kept != null) {
            index = kept
        } else if (files.exists(indexPath)) {
            // Unreadable (a lost key, a damaged file): without it nothing kept could be found or
            // evicted, so what it listed goes. Changes still to send, and their notes, stay.
            Diagnostics.error("store.unreadable", detail = "index")
            for (path in files.list(root)) if (path.name !in KEPT_WITHOUT_INDEX && !path.name.startsWith(PARKED)) runCatching { files.deleteRecursively(path) }
        }
    }

    // Articles

    /** A kept article with its text, if the text is kept. */
    fun entry(id: String): Entry? {
        val summary = read(entryPath(id), Entry.serializer()) ?: return null
        touch(key(id))
        return summary.copy(content = read(htmlPath(id), String.serializer()))
    }

    /** The article's images kept for reading offline: address to `data:` URI. */
    fun images(id: String): Map<String, String> = read(imagesPath(id), MapSerializer(String.serializer(), String.serializer())).orEmpty()

    fun putImages(id: String, images: Map<String, String>) = write(imagesPath(id), MapSerializer(String.serializer(), String.serializer()), images, key(id))

    /** A kept article without its text. */
    fun summary(id: String): Entry? = read(entryPath(id), Entry.serializer())

    fun hasEntry(id: String): Boolean = files.exists(entryPath(id))

    /** Whether the article's text is kept, without reading it. */
    fun hasText(id: String): Boolean = files.exists(htmlPath(id))

    /** Whether pictures are kept for the article, without reading them. */
    fun hasImages(id: String): Boolean = files.exists(imagesPath(id))

    /** Whether the article's paragraphs are kept, without reading them. */
    fun hasParagraphs(id: String): Boolean = files.exists(textPath(id))

    /** Keeps [entry]; its text, when it has some, goes in a file of its own so listing articles never reads it. */
    fun putEntry(entry: Entry) = batch {
        val kept = summary(entry.id)?.contentVersion
        // New text (another version, or one not known): the paragraphs kept were made from the old
        // text, so they go, and the next offline save asks for them again with the text.
        if (entry.content != null && (entry.contentVersion == null || entry.contentVersion != kept)) dropParagraphs(entry.id)
        entry.content?.let { write(htmlPath(entry.id), String.serializer(), it, key(entry.id)) }
        // Without text, the kept text's version stays with it.
        val version = entry.contentVersion ?: if (entry.content == null) kept else null
        write(entryPath(entry.id), Entry.serializer(), entry.copy(content = null, contentVersion = version), key(entry.id))
        // Articles opened are kept even with offline saving off, when nothing else evicts: well past
        // the limit, the least recently used go. (Keeping for offline evicts to the limit itself.)
        if (usedBytes() > limitBytes + limitBytes / 4) evict()
    }

    private fun dropParagraphs(id: String) {
        locked {
            val path = textPath(id)
            if (!files.exists(path)) return
            val size = files.metadata(path).size ?: 0
            files.delete(path)
            update { current ->
                val item = current.items[key(id)] ?: return@update current
                current.copy(items = current.items + (key(id) to item.copy(bytes = (item.bytes - size).coerceAtLeast(0))))
            }
        }
    }

    /** The articles kept offline, most recently used first, without their text. */
    fun entries(): List<Entry> = index.items.entries
        .filter { it.key.startsWith("entry:") }
        .sortedByDescending { it.value.usedAt }
        .mapNotNull { read(entryPath(it.key.removePrefix("entry:")), Entry.serializer()) }

    /** Whether the article's text was saved within [maxAgeMs]; older copies are fetched again. */
    fun isFresh(id: String, maxAgeMs: Long): Boolean = index.items[key(id)]?.let { now() - it.savedAt < maxAgeMs } == true && hasText(id)

    fun removeEntry(id: String) {
        locked {
            files.delete(entryPath(id))
            files.delete(htmlPath(id))
            files.delete(imagesPath(id))
            files.list(root).filter { it.name.startsWith("plan-${safe(id)}-") }.forEach { files.delete(it) }
            files.delete(textPath(id))
            files.delete(notesPath(id))
            update { it.copy(items = it.items - key(id)) }
        }
    }

    // The copied link last offered for saving, so it is offered once.

    fun offeredLink(): String? = read(root / "offered-link", String.serializer())

    fun putOfferedLink(link: String) = write(root / "offered-link", String.serializer(), link, null)

    // Lists

    /** The first page of a list as last seen ([key] names the view and its filters), to show before the instance answers. */
    fun page(key: String): List<Entry>? = read(pagePath(key), ListSerializer(Entry.serializer()))

    /** Keeps a list's first page, without the articles' text; only the [PAGES] most recently seen lists are kept. */
    fun putPage(key: String, items: List<Entry>) {
        locked {
            write(pagePath(key), ListSerializer(Entry.serializer()), items.map { it.copy(content = null) }, null)
            val pages = files.list(root).filter { it.name.startsWith("page-") }
            if (pages.size > PAGES) pages.sortedBy { files.metadata(it).lastModifiedAtMillis ?: 0 }.take(pages.size - PAGES).forEach { files.delete(it) }
        }
    }

    /** Changes an article, or with null drops it, in every kept list, so a list shown before the instance answers is current. */
    fun amendPages(id: String, change: (Entry) -> Entry?) {
        locked {
            for (path in files.list(root).filter { it.name.startsWith("page-") }) {
                val items = read(path, ListSerializer(Entry.serializer())) ?: continue
                if (items.none { it.id == id }) continue
                write(path, ListSerializer(Entry.serializer()), items.mapNotNull { if (it.id == id) change(it)?.copy(content = null) else it }, null)
            }
        }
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

    fun changes(): List<Change> {
        val path = root / "changes"
        return read(path, ListSerializer(Change.serializer())) ?: run {
            // Unreadable: set aside rather than replaced by the next change, for a bug report.
            if (files.exists(path)) locked {
                if (read(path, ListSerializer(Change.serializer())) == null && files.exists(path)) {
                    Diagnostics.error("store.unreadable", detail = "changes")
                    runCatching { files.atomicMove(path, root / "changes.unreadable") }
                }
            }
            emptyList()
        }
    }

    /** Adds a change, folding it into an earlier one for the same article where that is the same thing. */
    fun addChange(change: Change) {
        locked {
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
                // An article's flags and tags are only ever set, so later ones fold into the earlier change.
                is Change.Update -> when {
                    pending.any { it is Change.Delete && it.entryId == change.entryId } -> true
                    else -> pending.indexOfLast { it is Change.Update && it.entryId == change.entryId }.takeIf { it >= 0 }?.let { at ->
                        val earlier = pending[at] as Change.Update
                        // A tag added then removed (or the other way round) is just the later of the two.
                        fun List<String>.without(other: List<String>) = filterNot { tag -> other.any { Tags.same(it, tag) } }
                        val added = earlier.addTags.without(change.removeTags) + change.addTags.without(earlier.removeTags + earlier.addTags)
                        val removed = earlier.removeTags.without(change.addTags) + change.removeTags.without(earlier.addTags + earlier.removeTags)
                        pending[at] = Change.Update(change.entryId, change.archived ?: earlier.archived, change.starred ?: earlier.starred, added, removed)
                        true
                    } ?: false
                }
                // Deleting an article makes its pending flags and progress moot.
                is Change.Delete -> {
                    pending.removeAll { (it is Change.Update && it.entryId == change.entryId) || (it is Change.Progress && it.entryId == change.entryId) }
                    false
                }
                is Change.EditAnnotation -> {
                    val added = pending.indexOfFirst { it is Change.AddAnnotation && it.localId == change.annotationId }
                    val edited = pending.indexOfLast { it is Change.EditAnnotation && it.annotationId == change.annotationId }
                    when {
                        added >= 0 -> { pending[added] = (pending[added] as Change.AddAnnotation).copy(text = change.text); true }
                        edited >= 0 -> { pending[edited] = change; true }
                        else -> false
                    }
                }
                // The same link saved twice before it was sent: once, with the tags of both.
                is Change.Save -> pending.indexOfFirst { it is Change.Save && it.url == change.url }.takeIf { it >= 0 }?.let { at ->
                    val earlier = pending[at] as Change.Save
                    pending[at] = earlier.copy(tags = (earlier.tags + change.tags).distinctBy { it.lowercase() })
                    true
                } ?: false
                is Change.DeleteAnnotation -> {
                    val neverSent = pending.any { it is Change.AddAnnotation && it.localId == change.annotationId }
                    pending.removeAll { it.highlightId == change.annotationId && it !is Change.DeleteAnnotation }
                    // A highlight made and removed offline never reaches the instance at all.
                    neverSent
                }
                else -> false
            }
            if (!folded) pending += change
            if (pending.size == 1 && !folded) updateSyncNotes { it.copy(pendingSince = now()) }
            putChanges(pending)
        }
    }

    fun putChanges(changes: List<Change>) = write(root / "changes", ListSerializer(Change.serializer()), changes, null)

    /**
     * Rewrites the queue from what it holds now, under the store's lock: a sync removes what it
     * sent without losing changes made while it was sending.
     */
    fun updateChanges(transform: (List<Change>) -> List<Change>) = locked { putChanges(transform(changes())) }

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

    /** Changes the sync notes from what they hold now, under the store's lock. */
    internal fun updateSyncNotes(transform: (SyncNotes) -> SyncNotes) = locked { putSyncNotes(transform(syncNotes())) }

    internal fun time(): Long = now()

    // Space

    fun usedBytes(): Long = index.items.values.sumOf { it.bytes }

    /**
     * Drops the least recently used articles until the store fits; articles in [keep] (the listen
     * queue) go last.
     */
    /** Articles evicted last whatever [evict] is told: the listen queue, set when keeping for offline. */
    var pinned: Set<String> = emptySet()

    fun evict(keep: Set<String> = emptySet()) = batch {
        var used = usedBytes()
        if (used <= limitBytes) return@batch
        val candidates = index.items.entries
            .sortedWith(compareBy<Map.Entry<String, StoredItem>> { it.key.removePrefix("entry:").let { id -> id in keep || id in pinned } }.thenBy { it.value.usedAt })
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

    /**
     * Forgets everything: on disconnect, or from Settings. With [keepChangesFor], the changes still
     * to send (and what they need) stay, and wait for the phone to connect to that instance again;
     * changes parked for other instances stay too. What stays is never rewritten, so nothing is lost
     * if the app stops halfway.
     */
    fun clear(keepChangesFor: String? = null) {
        locked {
            if (keepChangesFor == null) {
                wipe { false }
                return@locked
            }
            val hasChanges = changes().isNotEmpty()
            wipe { name -> name.startsWith(PARKED) || (hasChanges && name in setOf("changes", "sync-notes")) }
            if (hasChanges) write(root / "changes-owner", String.serializer(), keepChangesFor, null)
        }
    }

    /**
     * Connected as [baseUrl] (an instance's account, [com.vibewatch.wallaby.core.api.Connection.owner]).
     * Changes kept from a connection to another instance, or another account on it, are parked for it
     * (sent if the phone connects as that one again); changes parked for this one come back. The
     * owner is forgotten last, so if the app stops halfway the next start finishes the move rather
     * than sending one instance's changes to another.
     */
    fun adoptChanges(baseUrl: String) {
        locked {
            val owner = read(root / "changes-owner", String.serializer())
            if (owner != null && owner != baseUrl) park(owner)
            unpark(baseUrl)
            files.delete(root / "changes-owner")
        }
    }

    private fun park(owner: String) {
        val current = changes()
        if (current.isEmpty()) {
            files.delete(root / "changes")
            files.delete(root / "sync-notes")
            return
        }
        if (!files.exists(parkedChanges(owner))) {
            files.atomicMove(root / "changes", parkedChanges(owner))
        } else {
            val parked = read(parkedChanges(owner), ListSerializer(Change.serializer())).orEmpty()
            write(parkedChanges(owner), ListSerializer(Change.serializer()), parked + current, null)
            files.delete(root / "changes")
        }
        val notes = read(root / "sync-notes", SyncNotes.serializer())
        if (notes != null) write(parkedNotes(owner), SyncNotes.serializer(), merged(read(parkedNotes(owner), SyncNotes.serializer()), notes), null)
        files.delete(root / "sync-notes")
    }

    private fun unpark(baseUrl: String) {
        if (!files.exists(parkedChanges(baseUrl))) return
        val current = changes()
        if (current.isEmpty()) {
            files.atomicMove(parkedChanges(baseUrl), root / "changes")
        } else {
            val parked = read(parkedChanges(baseUrl), ListSerializer(Change.serializer())).orEmpty()
            putChanges(parked + current)
            files.delete(parkedChanges(baseUrl))
        }
        read(parkedNotes(baseUrl), SyncNotes.serializer())?.let { putSyncNotes(merged(it, syncNotes())) }
        files.delete(parkedNotes(baseUrl))
    }

    /** Both sets of notes: highlight ids and quotes from either, the earliest waiting change, the latest failure. */
    private fun merged(older: SyncNotes?, newer: SyncNotes): SyncNotes = if (older == null) newer else SyncNotes(
        unsynced = older.unsynced + newer.unsynced,
        serverIds = older.serverIds + newer.serverIds,
        refusedLinks = (older.refusedLinks + newer.refusedLinks).distinct(),
        pendingSince = listOfNotNull(older.pendingSince, newer.pendingSince).minOrNull(),
        failure = newer.failure ?: older.failure,
    )

    private fun parkedChanges(baseUrl: String) = root / "$PARKED-changes-${safe(baseUrl)}"
    private fun parkedNotes(baseUrl: String) = root / "$PARKED-notes-${safe(baseUrl)}"

    /** Deletes every file kept except those [keep] names. */
    private fun wipe(keep: (String) -> Boolean) {
        locked {
            // Background work may still be writing a file: what it adds is deleted on the next try.
            for (attempt in 1..3) {
                try {
                    if (files.exists(root)) for (path in files.list(root)) if (!keep(path.name)) files.deleteRecursively(path)
                    break
                } catch (error: okio.IOException) {
                    if (attempt == 3) throw error
                }
            }
            files.createDirectories(root)
            index = StoreIndex()
            dirty = false
        }
    }

    // Files

    private fun key(entryId: String) = "entry:$entryId"
    private fun entryPath(id: String) = root / "entry-${safe(id)}"
    private fun htmlPath(id: String) = root / "html-${safe(id)}"
    private fun imagesPath(id: String) = root / "images-${safe(id)}"
    private fun pagePath(key: String) = root / "page-${safe(key)}"
    private fun textPath(id: String) = root / "text-${safe(id)}"
    private fun notesPath(id: String) = root / "notes-${safe(id)}"
    private fun planPath(entryId: String, voice: String) = root / "plan-${safe(entryId)}-${safe(voice)}"

    /** Marks an article used; written with the next change, or once a minute at most when only reading. */
    private fun touch(key: String) {
        locked {
            val item = index.items[key] ?: return
            index = index.copy(items = index.items + (key to item.copy(usedAt = now())))
            dirty = true
            if (now() - persistedAt >= TOUCH_WRITE_MS) persist()
        }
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
        locked {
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
    }

    private fun update(change: (StoreIndex) -> StoreIndex) {
        locked {
            index = change(index)
            dirty = true
            persist()
        }
    }

    private var dirty = false
    private var persistedAt = 0L
    private var batching = 0

    /**
     * Runs [work] writing the index once at the end rather than after every file: keeping one
     * article writes its summary, text, paragraphs and plan.
     */
    inline fun <T> batch(work: () -> T): T {
        beginBatch()
        try {
            return work()
        } finally {
            endBatch()
        }
    }

    @PublishedApi internal fun beginBatch() { locked { batching++ } }

    @PublishedApi internal fun endBatch() = locked {
        batching--
        persist()
    }

    /**
     * Changes to the store happen one at a time: on iOS, coroutines resumed by the network run on
     * several threads, and two writes of one file, or two additions to the queue of changes, would
     * otherwise race (the second move finding its temporary file gone, or a change lost). Reentrant.
     */
    private val lock = SynchronizedObject()

    private inline fun <T> locked(work: () -> T): T = synchronized(lock, work)

    private fun persist() {
        locked {
            if (!dirty || batching > 0) return
            val sealed = sealer.seal(json.encodeToString(StoreIndex.serializer(), index).encodeToByteArray())
            val temporary = root / "index.tmp"
            files.write(temporary) { write(sealed) }
            files.atomicMove(temporary, root / "index")
            dirty = false
            persistedAt = now()
        }
    }

    private fun safe(value: String): String = buildString { value.forEach { if (it.isLetterOrDigit() || it == '_' || it == '-') append(it) else append('~').append(it.code.toString(16)) } }

    companion object {
        const val DEFAULT_LIMIT = 500L * 1024 * 1024
        private const val TOUCH_WRITE_MS = 60_000L
        const val PAGES = 12
        /** Files that don't depend on the index: changes still to send and what sending them needs. */
        private const val PARKED = "parked"
        private val KEPT_WITHOUT_INDEX = setOf("changes", "sync-notes", "changes-owner", "changes.unreadable", "offered-link", "tags")
    }
}

private fun <T> ListSerializer(element: KSerializer<T>) = kotlinx.serialization.builtins.ListSerializer(element)
