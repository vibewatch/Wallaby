package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.speech.ModelDownload
import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.Annotation
import com.vibewatch.wallaby.core.api.DailyReview
import com.vibewatch.wallaby.core.api.ReviewItem
import com.vibewatch.wallaby.core.api.ReviewResult
import com.vibewatch.wallaby.core.api.AnnotationAnchor
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.EntryPage
import com.vibewatch.wallaby.core.api.Fetched
import com.vibewatch.wallaby.core.api.LibraryTag
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.library.Tags
import com.vibewatch.wallaby.core.listen.overviewPlans
import com.vibewatch.wallaby.core.reader.QuoteSelection
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import com.vibewatch.wallaby.core.speech.speechLanguageOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.random.Random

/** What a prefetch run did, for logs and the Settings screen. */
data class PrefetchReport(val articles: Int, val plans: Int, val failed: Int)

/**
 * The library as the apps see it: the instance when it can be reached, the offline copy when it
 * cannot. Changes made offline are applied to the copy at once and replayed, in order, later.
 */
class Library(val api: WallabyApi, val store: OfflineStore) {
    private val syncLock = Mutex()

    /** A page of a view or search, of one [tag] or all, from one [site] (a domain) or all; offline, the articles kept on the phone that belong in it. */
    @Throws(Exception::class)
    suspend fun entries(view: LibraryView, query: String = "", page: Int = 1, tag: LibraryTag? = null, site: String? = null): EntryPage = try {
        api.entries(view, query, page, tag = tag?.let { it.slug.ifEmpty { it.label } }, site = site)
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        val kept = store.entries().filter { entry ->
            val inView = when (view) {
                LibraryView.Unread -> !entry.archived
                LibraryView.Archive -> entry.archived
                LibraryView.Starred -> entry.starred
                LibraryView.All -> true
            }
            inView && (query.isBlank() || entry.title.contains(query.trim(), ignoreCase = true)) &&
                (tag == null || entry.tags.any { Tags.same(it, tag.label) }) &&
                (site == null || entry.domain?.contains(site, ignoreCase = true) == true)
        }
        if (page > 1) EntryPage(emptyList(), page, 30, kept.size, offline = true) else EntryPage(kept, 1, kept.size.coerceAtLeast(1), kept.size, offline = true)
    }

    /** An article with its text, kept for reading offline. */
    @Throws(Exception::class)
    suspend fun entry(id: String): Entry = try {
        api.entry(id).also(store::putEntry)
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.entry(id)?.takeIf { it.content != null } ?: throw WallabyException("This article isn’t saved for offline reading.", 0, "offline")
    }

    fun isOffline(id: String): Boolean = store.hasEntry(id) && store.entry(id)?.content != null

    /** Stars, archives, or retags [entry], keeping its text; offline, the change shows at once and is sent later. */
    @Throws(Exception::class)
    suspend fun update(entry: Entry, archived: Boolean? = null, starred: Boolean? = null, tags: List<String>? = null): Entry {
        val id = entry.id
        val changed = entry.copy(archived = archived ?: entry.archived, starred = starred ?: entry.starred, tags = tags ?: entry.tags)
        store.entry(id)?.let { kept -> store.putEntry(kept.copy(archived = changed.archived, starred = changed.starred, tags = changed.tags)) }
        return offlineOr(Change.Update(id, archived, starred, tags), { changed }) {
            // The instance answers without the article's text; keep the one the reader is showing.
            api.update(id, archived, starred, tags).also { fresh -> if (store.hasEntry(id)) store.putEntry(fresh) }.let { it.copy(content = it.content ?: entry.content) }
        }
    }

    /** Archives an article known only by its id (when a listened article finishes). */
    @Throws(Exception::class)
    suspend fun archive(id: String) {
        val entry = store.entry(id) ?: runCatching { api.entry(id) }.getOrNull() ?: return
        update(entry, archived = true)
    }

    @Throws(Exception::class)
    suspend fun delete(id: String) {
        store.removeEntry(id)
        offlineOr(Change.Delete(id), { }) { api.delete(id) }
    }

    @Throws(Exception::class)
    suspend fun progress(id: String, fraction: Double? = null, paragraph: Int? = null) {
        store.entry(id)?.let { kept ->
            store.putEntry(kept.copy(
                readingProgress = maxOf(kept.readingProgress, fraction ?: 0.0),
                listenParagraph = paragraph ?: kept.listenParagraph,
            ))
        }
        offlineOr(Change.Progress(id, fraction, paragraph), { }) { api.progress(id, fraction, paragraph) }
    }

    // Tags

    /** The reader's tags, most used first; offline, the list last seen. */
    @Throws(Exception::class)
    suspend fun tags(): List<LibraryTag> = try {
        api.tags().also(store::putTags)
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.tags().orEmpty()
    }.sortedWith(compareByDescending<LibraryTag> { it.entryCount }.thenBy { it.label.lowercase() })

    /** Replaces [entry]'s tags; offline, the change shows at once and is sent later. */
    @Throws(Exception::class)
    suspend fun setTags(entry: Entry, tags: List<String>): Entry {
        val labels = Tags.normalize(tags)
        val added = labels.filter { label -> entry.tags.none { Tags.same(it, label) } }
        // New labels join the list to choose from, so they can be picked again offline.
        val known = store.tags().orEmpty()
        val fresh = added.filter { label -> known.none { Tags.same(it.label, label) } }.map { LibraryTag(label = it) }
        if (fresh.isNotEmpty()) store.putTags(known + fresh)
        return update(entry, tags = labels)
    }

    // Highlight review

    /** The day's highlight review; offline, the list last seen, less the ones answered since. */
    @Throws(Exception::class)
    suspend fun review(): DailyReview {
        if (store.changes().any { it is Change.Review }) sync()
        val review = try {
            api.review().also(store::putReview)
        } catch (error: WallabyException) {
            if (!error.unreachable) throw error
            store.review() ?: DailyReview(items = emptyList())
        }
        val answered = store.changes().filterIsInstance<Change.Review>().map { it.annotationId }.toSet()
        return if (answered.isEmpty()) review else review.copy(items = review.items.filterNot { it.annotation.id in answered })
    }

    /** Answers one highlight of the day's review; offline, it leaves the list at once and is sent later. */
    @Throws(Exception::class)
    suspend fun answerReview(item: ReviewItem, result: ReviewResult) {
        offlineOr(Change.Review(item.annotation.id, result.wire), offline = { }) { api.answerReview(item.annotation.id, result) }
        store.review()?.let { kept -> store.putReview(kept.copy(reviewed = kept.reviewed + 1, items = kept.items.filterNot { it.annotation.id == item.annotation.id })) }
    }

    // Text and highlights

    /** The article's readable paragraphs for the text view; offline, the copy kept with the article. */
    @Throws(Exception::class)
    suspend fun paragraphs(id: String): List<String> = try {
        api.paragraphs(id).also { store.putParagraphs(id, it) }
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.paragraphs(id) ?: throw WallabyException("This article’s text isn’t saved for offline reading.", 0, "offline")
    }

    /**
     * The article's highlights. Ones made offline are sent first, so the list is the instance's;
     * while it cannot be reached, the copy kept on the phone, with the offline changes applied.
     */
    @Throws(Exception::class)
    suspend fun annotations(entryId: String): List<Annotation> {
        if (store.changes().any { it.highlightId != null }) sync()
        val pending = store.changes().any { it.highlightId != null && it.entryOf() == entryId }
        if (!pending) {
            try {
                return api.annotations(entryId).also { store.putAnnotations(entryId, it) }
            } catch (error: WallabyException) {
                if (!error.unreachable) throw error
            }
        }
        return store.annotations(entryId).orEmpty()
    }

    /** Highlights [selection]; offline, it shows at once and is sent later. */
    @Throws(Exception::class)
    suspend fun highlight(entryId: String, selection: QuoteSelection, note: String? = null): Annotation {
        val text = note?.takeIf { it.isNotBlank() }
        val local = Annotation(
            id = LOCAL + Random.nextLong().toULong().toString(16),
            entryId = entryId,
            text = text,
            quote = selection.quote,
            anchors = listOf(AnnotationAnchor(selection.paragraph, selection.start, selection.end)),
        )
        val change = Change.AddAnnotation(local.id, entryId, selection.quote, selection.prefix, selection.suffix, text)
        return offlineOr(change, { keepAnnotations(entryId) { it + local }; local }) {
            api.highlight(entryId, selection.quote, selection.prefix, selection.suffix, text).also { fresh -> keepAnnotations(entryId) { it + fresh } }
        }
    }

    /** Sets a highlight's note; offline, the change shows at once and is sent later. */
    @Throws(Exception::class)
    suspend fun editNote(annotation: Annotation, note: String): Annotation {
        val id = serverId(annotation.id)
        val edited = annotation.copy(id = id, text = note.takeIf { it.isNotBlank() })
        keepAnnotations(annotation.entryId) { list -> list.map { if (it.id == id) edited else it } }
        if (id.startsWith(LOCAL)) {
            // Not sent yet: the note goes with it, now if the instance can be reached.
            store.addChange(Change.EditAnnotation(id, annotation.entryId, note))
            sync()
            return edited
        }
        return offlineOr(Change.EditAnnotation(id, annotation.entryId, note), { edited }) {
            api.updateAnnotation(id, note).also { fresh -> keepAnnotations(annotation.entryId) { list -> list.map { if (it.id == id) fresh else it } } }
        }
    }

    /** Removes a highlight; offline, it disappears at once and is removed on the instance later. */
    @Throws(Exception::class)
    suspend fun deleteAnnotation(annotation: Annotation) {
        val id = serverId(annotation.id)
        keepAnnotations(annotation.entryId) { list -> list.filterNot { it.id == id } }
        if (id.startsWith(LOCAL)) {
            store.addChange(Change.DeleteAnnotation(id, annotation.entryId))
            sync()
            return
        }
        offlineOr(Change.DeleteAnnotation(id, annotation.entryId), { }) {
            try {
                api.deleteAnnotation(id)
            } catch (error: WallabyException) {
                if (error.status != 404) throw error
            }
        }
    }

    /** Quotes of highlights made offline that the instance refused (the article's text changed), to tell the reader. */
    fun unsyncedHighlights(entryId: String): List<String> = store.syncNotes().unsynced[entryId].orEmpty()

    fun dismissUnsyncedHighlights(entryId: String) {
        val notes = store.syncNotes()
        store.putSyncNotes(notes.copy(unsynced = notes.unsynced - entryId))
    }

    /** The instance's id for a highlight made offline, once it has been sent. */
    private fun serverId(id: String): String = if (id.startsWith(LOCAL)) store.syncNotes().serverIds[id] ?: id else id

    private fun keepAnnotations(entryId: String, change: (List<Annotation>) -> List<Annotation>) {
        store.putAnnotations(entryId, change(store.annotations(entryId).orEmpty()))
    }

    // Briefing

    /** The latest daily briefing, kept for the widgets; the kept one when the instance can't be reached. */
    @Throws(Exception::class)
    suspend fun latestBriefing(): Briefing? = try {
        api.latestBriefing()?.also(store::putBriefing)
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.briefing()
    }

    // Queue

    @Throws(Exception::class)
    suspend fun queue(): List<QueueItem> = try {
        api.queue().also(store::putQueue)
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.queue().orEmpty()
    }

    @Throws(Exception::class)
    suspend fun enqueue(entry: Entry, next: Boolean = false): List<QueueItem> {
        offlineOr(Change.Enqueue(entryId = entry.id, next = next), {
            val kept = store.queue().orEmpty().filterNot { it.entry?.id == entry.id }
            val item = QueueItem("local-${entry.id}", entry = entry.copy(content = null))
            store.putQueue(if (next) listOf(item) + kept else kept + item)
        }) { api.enqueue(entryId = entry.id, next = next) }
        return queue()
    }

    @Throws(Exception::class)
    suspend fun enqueueOverview(artifactId: String, next: Boolean = false): List<QueueItem> {
        api.enqueue(artifactId = artifactId, next = next)
        return queue()
    }

    @Throws(Exception::class)
    suspend fun dequeue(item: QueueItem): List<QueueItem> {
        store.putQueue(store.queue().orEmpty().filterNot { it.id == item.id })
        if (!item.id.startsWith("local-")) offlineOr(Change.Dequeue(item.id), { }) { api.dequeue(item.id) }
        return queue()
    }

    // Speech

    /**
     * An article's speech plan: the copy kept offline when there is one for [voice], or pages from
     * the instance, falling back to the copy when the instance cannot be reached.
     */
    fun plans(entryId: String): PlanSource = PlanSource { voice, from ->
        val kept = store.plan(entryId, voice)?.page
        if (kept != null) return@PlanSource kept.from(from)
        try {
            api.speech(entryId, voice, from)
        } catch (error: WallabyException) {
            if (!error.unreachable) throw error
            throw WallabyException("This article’s voice isn’t saved for offline listening.", 0, "offline")
        }
    }

    @Throws(Exception::class)
    suspend fun overviewPlans(artifactId: String): PlanSource {
        val kept = store.overview(artifactId)
        val speech = try {
            when (val fetched = api.overviewSpeech(artifactId, kept?.etag)) {
                is Fetched.Fresh -> fetched.value.also { store.putOverview(artifactId, StoredOverview(it, fetched.etag)) }
                Fetched.NotModified -> kept!!.speech
            }
        } catch (error: WallabyException) {
            if (!error.unreachable || kept == null) throw error
            kept.speech
        }
        return overviewPlans(speech)
    }

    // Sync

    /** Replays changes made offline. Stops at the first that cannot reach the instance; drops ones it refuses. */
    @Throws(Exception::class)
    suspend fun sync(): Boolean = syncLock.withLock {
        val pending = store.changes().toMutableList()
        while (pending.isNotEmpty()) {
            val change = pending.first()
            try {
                val sent = apply(change)
                if (change is Change.AddAnnotation && sent != null) {
                    for (i in 1 until pending.size) pending[i] = pending[i].renamed(change.localId, sent)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WallabyException) {
                if (error.unreachable || error.status >= 500) {
                    store.putChanges(pending)
                    return false
                }
                // Deleted on the server, or no longer valid: the server's state wins.
                if (change is Change.AddAnnotation) refused(change)
            }
            pending.removeAt(0)
            store.putChanges(pending)
        }
        true
    }

    /**
     * Keeps articles and their voice ready for offline use: the listen queue first, then the newest
     * unread, then starred. Plans are fetched whole and only when they changed.
     */
    @Throws(Exception::class)
    /**
     * Keeps the listen queue, the newest unread and the starred articles, with their speech plans
     * for [voice]. [prepareVoice] fetches a voice the plans need that the app does not ship (the
     * Chinese one), once, so those articles can be heard offline too.
     */
    suspend fun prefetch(voice: String, unread: Int = 30, withVoice: Boolean = true, prepareVoice: (suspend (ModelDownload) -> Unit)? = null): PrefetchReport {
        sync()
        val queue = queue()
        val ids = LinkedHashSet<String>()
        queue.mapNotNullTo(ids) { it.entry?.id }
        api.entries(LibraryView.Unread, perPage = unread.coerceIn(1, 100)).items.mapTo(ids) { it.id }
        api.entries(LibraryView.Starred, perPage = 30).items.mapTo(ids) { it.id }
        var articles = 0
        var plans = 0
        var failed = 0
        var voiceAllowed = withVoice
        val voicesReady = mutableSetOf<String>()
        for (id in ids) {
            try {
                val entry = if (store.isFresh(id, DAY_MS)) store.entry(id)!! else api.entry(id).also(store::putEntry).also { articles++; keepText(id) }
                if (voiceAllowed && speechLanguageOf(entry.language) != null) {
                    if (fetchPlan(id, voice)) plans++
                    val download = store.plan(id, voice)?.page?.download
                    if (download != null && prepareVoice != null && voicesReady.add(download.model.sha256 + download.voice.sha256)) {
                        try { prepareVoice(download) } catch (cancelled: CancellationException) { throw cancelled } catch (_: Exception) { failed++ }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: WallabyException) {
                if (error.unreachable) throw error
                // Plans need Wallaby Plus or a natural voice on the instance; articles are still kept.
                if (error.code == "plan_required" || error.code == "unavailable") voiceAllowed = false else failed++
            }
        }
        queue.mapNotNull { it.artifact?.takeIf { artifact -> artifact.ready && artifact.kind == "audio_overview" } }.forEach { artifact ->
            runCatching { overviewPlans(artifact.id) }
        }
        store.evict(keep = queue.mapNotNull { it.entry?.id }.toSet())
        return PrefetchReport(articles, plans, failed)
    }

    /** Keeps an article's paragraphs and highlights with it, so they can be read and highlighted offline. */
    private suspend fun keepText(id: String) {
        try {
            store.putParagraphs(id, api.paragraphs(id))
            if (store.changes().none { it.highlightId != null && it.entryOf() == id }) store.putAnnotations(id, api.annotations(id))
        } catch (error: WallabyException) {
            if (error.unreachable) throw error
            // Without them the article still reads in the page view.
        }
    }

    /** Fetches an article's whole plan, paging when it is too large to send at once. True when it changed. */
    private suspend fun fetchPlan(id: String, voice: String): Boolean {
        val kept = store.plan(id, voice)
        try {
            return when (val fetched = api.speechAll(id, voice, kept?.etag)) {
                Fetched.NotModified -> false
                is Fetched.Fresh -> { store.putPlan(id, voice, StoredPlan(fetched.value, fetched.etag)); true }
            }
        } catch (error: WallabyException) {
            if (error.code != "plan_too_large") throw error
        }
        val first = api.speech(id, voice, 0, PAGE)
        val paragraphs = first.paragraphs.toMutableList()
        while (paragraphs.size < first.paragraphCount) {
            val page = api.speech(id, voice, paragraphs.size, PAGE)
            if (page.paragraphs.isEmpty()) break
            paragraphs += page.paragraphs
        }
        store.putPlan(id, voice, StoredPlan(SpeechPlanPage(first.model, first.voice, first.sampleRate, first.paragraphCount, 0, paragraphs, first.language, first.download)))
        return true
    }

    /** Disconnecting forgets everything kept offline. */
    fun clear() = store.clear()

    /** Sends [change]; for a highlight made offline, returns the id the instance gave it. */
    private suspend fun apply(change: Change): String? {
        when (change) {
            is Change.Update -> api.update(change.entryId, change.archived, change.starred, change.tags)
            is Change.Progress -> api.progress(change.entryId, change.fraction, change.paragraph)
            is Change.Enqueue -> api.enqueue(change.entryId, change.artifactId, change.next)
            is Change.Dequeue -> api.dequeue(change.itemId)
            is Change.Delete -> api.delete(change.entryId)
            is Change.AddAnnotation -> {
                val fresh = api.highlight(change.entryId, change.quote, change.prefix, change.suffix, change.text)
                val notes = store.syncNotes()
                store.putSyncNotes(notes.copy(serverIds = notes.serverIds + (change.localId to fresh.id)))
                keepAnnotations(change.entryId) { list -> list.map { if (it.id == change.localId) fresh else it } }
                return fresh.id
            }
            is Change.EditAnnotation -> api.updateAnnotation(change.annotationId, change.text)
            is Change.DeleteAnnotation -> api.deleteAnnotation(change.annotationId)
            is Change.Review -> api.answerReview(change.annotationId, ReviewResult.entries.firstOrNull { it.wire == change.result } ?: ReviewResult.Again)
        }
        return null
    }

    /** A highlight made offline that the instance would not take: drop it and remember its words for the reader. */
    private fun refused(change: Change.AddAnnotation) {
        keepAnnotations(change.entryId) { list -> list.filterNot { it.id == change.localId } }
        val notes = store.syncNotes()
        val quotes = notes.unsynced[change.entryId].orEmpty() + change.quote
        store.putSyncNotes(notes.copy(unsynced = notes.unsynced + (change.entryId to quotes)))
    }

    private fun Change.entryOf(): String? = when (this) {
        is Change.AddAnnotation -> entryId
        is Change.EditAnnotation -> entryId
        is Change.DeleteAnnotation -> entryId
        else -> null
    }

    /** Runs [online]; when the instance cannot be reached, keeps [change] for later and returns [offline]. */
    private suspend fun <T> offlineOr(change: Change, offline: (WallabyException) -> T, online: suspend () -> T): T {
        // Earlier offline changes go first, so the server sees them in order.
        if (store.changes().isNotEmpty() && !sync()) {
            store.addChange(change)
            return offline(WallabyException("offline"))
        }
        return try {
            online()
        } catch (error: WallabyException) {
            if (!error.unreachable) throw error
            store.addChange(change)
            offline(error)
        }
    }

    private companion object {
        const val PAGE = 20
        const val LOCAL = "local-"
        const val DAY_MS = 24L * 60 * 60 * 1000
    }
}

/** The plan's paragraphs from [from], as a page the narrator reads. */
private fun SpeechPlanPage.from(from: Int): SpeechPlanPage =
    SpeechPlanPage(model, voice, sampleRate, paragraphCount, from, paragraphs.filter { it.index >= from }, language, download)
