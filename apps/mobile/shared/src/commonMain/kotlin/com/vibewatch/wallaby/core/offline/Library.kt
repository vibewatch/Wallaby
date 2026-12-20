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
import com.vibewatch.wallaby.core.api.ReadingLength
import com.vibewatch.wallaby.core.api.LibraryOrder
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.SaveResult
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.api.sharedLink
import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.library.Tags
import com.vibewatch.wallaby.core.listen.overviewPlans
import com.vibewatch.wallaby.core.listen.ListenState
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.reader.ArticleImages
import com.vibewatch.wallaby.core.reader.ArticleText
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.reader.QuoteSelection
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import com.vibewatch.wallaby.core.speech.speechLanguageOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.random.Random
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** What a prefetch run did, for logs and the Settings screen. */
/** A change waiting to be sent that the instance keeps failing on: what it is, the instance's answer, and the request to look up. */
data class StuckChange(val kind: String, val reason: String, val requestId: String?)

data class PrefetchReport(val articles: Int, val plans: Int, val failed: Int)

/**
 * The library as the apps see it: the instance when it can be reached, the offline copy when it
 * cannot. Changes made offline are applied to the copy at once and replayed, in order, later.
 */
class Library(val api: WallabyApi, val store: OfflineStore) {
    private val syncLock = Mutex()

    init {
        store.adoptChanges(api.owner)
    }

    /**
     * A page of a view or search, of one [tag] or all, from one [site] (a domain) or all. A view's first
     * page is kept to show next time before the instance answers ([keptPage]). Offline: that page, then
     * the other articles kept on the phone that belong in it.
     */
    @Throws(Exception::class)
    suspend fun entries(view: LibraryView, query: String = "", page: Int = 1, tag: LibraryTag? = null, site: String? = null, order: LibraryOrder = LibraryOrder.Newest, length: ReadingLength? = null): EntryPage =
        withContext(storeDispatcher) { entriesNow(view, query, page, tag, site, order, length) }

    private suspend fun entriesNow(view: LibraryView, query: String, page: Int, tag: LibraryTag?, site: String?, order: LibraryOrder, length: ReadingLength?): EntryPage = try {
        // Changes and links kept while offline go first, so the list includes them.
        if (page == 1 && store.changes().isNotEmpty()) sync()
        api.entries(view, query, page, tag = tag?.let { it.slug.ifEmpty { it.label } }, site = site, order = order, length = length).also { fresh ->
            // The kept first page is the list as it usually is: newest first, every length.
            if (page == 1 && query.isBlank() && order == LibraryOrder.Newest && length == null) store.putPage(pageKey(view, tag, site), fresh.items)
            keepCurrent(fresh.items)
        }
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        val kept = if (query.isBlank()) {
            // The article's own kept copy is fresher than the page's: progress, flags and tags.
            val listed = keptPage(view, tag, site)?.items.orEmpty().map { store.summary(it.id) ?: it }.filter { it.belongsIn(view, tag, site) }
            val shown = listed.mapTo(HashSet()) { it.id }
            listed + store.entries().filter { it.id !in shown && it.belongsIn(view, tag, site) }
        } else {
            // A search looks through the whole library, as online.
            searchKept(query).filter { it.belongsIn(LibraryView.All, tag, site) }
        }
        // The same order and length filter as online, over what is kept.
        val fitting = if (length == null) kept else kept.filter { length.fits(it.readingTime) }
        val found = when (order) {
            LibraryOrder.Newest -> fitting
            LibraryOrder.Oldest -> fitting.sortedBy { it.createdAt }
            LibraryOrder.Shortest -> fitting.sortedBy { it.readingTime }
            LibraryOrder.Longest -> fitting.sortedByDescending { it.readingTime }
        }
        if (page > 1) EntryPage(emptyList(), page, 30, found.size, offline = true) else EntryPage(found, 1, found.size.coerceAtLeast(1), found.size, offline = true)
    }

    /**
     * The kept articles with every word of [query] in their title, tags, site, highlights or text,
     * best first: a match in the title, then in highlights, then in the text.
     */
    fun searchKept(query: String): List<Entry> {
        val words = query.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        fun has(text: String) = text.lowercase().let { lower -> words.all { it in lower } }
        return store.entries().mapNotNull { entry ->
            val heading = listOfNotNull(entry.title, entry.domain).plus(entry.tags).joinToString(" ")
            val score = when {
                has(heading) -> 3
                store.annotations(entry.id).orEmpty().any { has(it.quote + " " + it.text.orEmpty()) } -> 2
                store.paragraphs(entry.id)?.let { has(it.joinToString(" ")) } == true -> 1
                else -> 0
            }
            if (score > 0) score to entry else null
        }.sortedByDescending { it.first }.map { it.second }
    }

    /** The kept articles as the phone's own search should know them: their text, highlights and tags. */
    fun searchableArticles(): List<SearchableArticle> = store.entries().map { entry ->
        val notes = store.annotations(entry.id).orEmpty()
        SearchableArticle(
            id = entry.id,
            title = entry.displayTitle,
            site = entry.domain.orEmpty().removePrefix("www."),
            text = store.paragraphs(entry.id).orEmpty().joinToString("\n").take(SEARCHABLE_TEXT),
            highlights = notes.map { note -> listOfNotNull(note.quote, note.text).joinToString(" — ") },
            tags = entry.tags,
        )
    }

    /**
     * The link in [copied] (what the reader copied) to offer to save: once per link, and only when it
     * isn't saved already. Null otherwise, and offline, where it couldn't be saved anyway.
     */
    suspend fun copiedLinkToOffer(copied: String?): String? {
        val link = sharedLink(copied) ?: return null
        if (store.offeredLink() == link) return null
        val saved = try {
            api.savedEntry(link)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return null
        }
        store.putOfferedLink(link)
        return link.takeIf { saved == null }
    }

    /** The first page of a view as last seen, with changes made since; null when it was never seen. */
    /**
     * Articles started and not finished, for Continue reading: from the instance (progress made on
     * any device), kept for offline, where the kept list is shown with this phone's progress.
     */
    @Throws(Exception::class)
    suspend fun continueReading(): List<Entry> = withContext(storeDispatcher) { continueReadingNow() }

    private suspend fun continueReadingNow(): List<Entry> = try {
        api.continueReading(CONTINUE).also { store.putPage(READING_PAGE, it) }
    } catch (error: WallabyException) {
        if (!error.unreachable) throw error
        store.page(READING_PAGE).orEmpty()
            .map { kept -> store.summary(kept.id) ?: kept }
            .filter { !it.archived && it.readingProgress > READING_STARTED && it.readingProgress < READING_FINISHED }
    }

    fun keptPage(view: LibraryView, tag: LibraryTag? = null, site: String? = null): EntryPage? =
        store.page(pageKey(view, tag, site))?.filter { it.belongsIn(view, tag, site) }?.let { EntryPage(it, 1, it.size.coerceAtLeast(1), it.size) }

    private fun pageKey(view: LibraryView, tag: LibraryTag?, site: String?) =
        listOfNotNull(view.apiName, tag?.let { "tag:" + it.label.lowercase() }, site?.let { "site:" + it.lowercase() }).joinToString("|")

    private fun Entry.belongsIn(view: LibraryView, tag: LibraryTag?, site: String?): Boolean {
        val inView = when (view) {
            LibraryView.Unread -> !archived
            LibraryView.Archive -> archived
            LibraryView.Starred -> starred
            LibraryView.All -> true
        }
        return inView && (tag == null || tags.any { Tags.same(it, tag.label) }) && (site == null || domain?.contains(site, ignoreCase = true) == true)
    }

    /**
     * Brings the articles kept on the phone up to date with changes made on other devices: archived,
     * starred, tagged, read further, or deleted. Articles with changes still to send keep the phone's
     * version. Quietly does nothing when the instance can't be reached.
     */
    @Throws(Exception::class)
    suspend fun refreshKept() {
        // Coming back to the app often: at most once every few minutes.
        if (keptRefreshed?.let { it.elapsedNow() < KEPT_REFRESH } == true) return
        keptRefreshed = TimeSource.Monotonic.markNow()
        catchUpKept()
    }

    private suspend fun catchUpKept() {
        val kept = store.entries().map { it.id }
        for (chunk in kept.chunked(IDS_PER_REQUEST)) {
            val fresh = try { api.summariesById(chunk) } catch (error: WallabyException) { if (error.unreachable) return else throw error }
            keepCurrent(fresh)
            val found = fresh.mapTo(HashSet()) { it.id }
            val pending = pendingSubjects()
            for (id in chunk) if (id !in found && id !in pending) forget(id)
        }
    }

    private var keptRefreshed: TimeMark? = null

    /** The instance's flags, progress and tags for articles kept on the phone, unless a change of the phone's is still to send. */
    private fun keepCurrent(fresh: List<Entry>) {
        if (fresh.isEmpty()) return
        val pending = pendingSubjects()
        for (entry in fresh) {
            if (entry.id in pending) continue
            val kept = store.summary(entry.id) ?: continue
            val current = kept.copy(archived = entry.archived, starred = entry.starred, tags = entry.tags, readingProgress = entry.readingProgress, listenParagraph = entry.listenParagraph, title = entry.title)
            if (current != kept) {
                store.putEntry(current)
                store.amendPages(entry.id) { current }
            }
        }
    }

    /** Articles the phone has changes for that haven't reached the instance. */
    private fun pendingSubjects(): Set<String> = store.changes().mapNotNullTo(HashSet()) { change ->
        when (change) {
            is Change.Update -> change.entryId
            is Change.Progress -> change.entryId
            is Change.Delete -> change.entryId
            is Change.AddAnnotation -> change.entryId
            is Change.EditAnnotation -> change.entryId
            is Change.DeleteAnnotation -> change.entryId
            else -> null
        }
    }

    /** An article deleted on another device leaves the phone too: its copy, and the kept lists. */
    private fun forget(id: String) {
        store.removeEntry(id)
        store.amendPages(id) { null }
    }

    /** An article with its text, kept for reading offline. */
    @Throws(Exception::class)
    suspend fun entry(id: String): Entry = withContext(storeDispatcher) { entryNow(id) }

    private suspend fun entryNow(id: String): Entry = try {
        api.entry(id).also(store::putEntry)
    } catch (error: WallabyException) {
        // Deleted on another device: the phone's copy goes too.
        if (error.status == 404 && id !in pendingSubjects()) forget(id)
        if (!error.unreachable) throw error
        store.entry(id)?.takeIf { it.content != null }?.let { ArticleImages.inline(it, store.images(id)) }
            ?: throw WallabyException("This article isn’t saved for offline reading.", 0, "offline")
    }

    /** The article as kept on the phone, with its text, to show while [entry] asks the instance; null when not kept. */
    fun keptEntry(id: String): Entry? = store.entry(id)?.takeIf { it.content != null }

    /** Whether the article can be read offline; cheap enough for every row of a list. */
    fun isOffline(id: String): Boolean = store.hasText(id)

    /** Stars, archives, or retags [entry], keeping its text; offline, the change shows at once and is sent later. */
    @Throws(Exception::class)
    suspend fun update(entry: Entry, archived: Boolean? = null, starred: Boolean? = null, tags: List<String>? = null): Entry {
        val id = entry.id
        val changed = entry.copy(archived = archived ?: entry.archived, starred = starred ?: entry.starred, tags = tags ?: entry.tags)
        fun keep(fresh: Entry) {
            if (store.hasEntry(id)) store.putEntry(fresh.copy(content = null))
            store.amendPages(id) { it.copy(archived = fresh.archived, starred = fresh.starred, tags = fresh.tags) }
        }
        keep(changed)
        // Tags go as the ones added and removed, so tags added on another device meanwhile stay.
        val added = tags?.filterNot { tag -> entry.tags.any { Tags.same(it, tag) } }.orEmpty()
        val removed = tags?.let { wanted -> entry.tags.filterNot { tag -> wanted.any { Tags.same(it, tag) } } }.orEmpty()
        return offlineOr(Change.Update(id, archived, starred, added, removed), { changed }) {
            // The instance answers without the article's text; keep the one the reader is showing.
            api.update(id, archived, starred, addTags = added, removeTags = removed).also(::keep).let { it.copy(content = it.content ?: entry.content) }
        }
    }

    // Several at once

    /**
     * Archives or stars several articles, [SYNC_PARALLEL] at a time, writing the store's index once.
     * Offline each is queued as for one, and they go together with the next sync.
     */
    @Throws(Exception::class)
    suspend fun updateAll(entries: List<Entry>, archived: Boolean? = null, starred: Boolean? = null): List<Entry> =
        store.batch { inParallel(entries) { update(it, archived, starred) } }

    /** Adds [tags] to each of [entries], keeping the tags each has. */
    @Throws(Exception::class)
    suspend fun tagAll(entries: List<Entry>, tags: List<String>): List<Entry> =
        store.batch { inParallel(entries) { setTags(it, it.tags + tags) } }

    /** Adds [entries] to the end of the listen queue in the order given; the queue that results. */
    @Throws(Exception::class)
    suspend fun enqueueAll(entries: List<Entry>): List<QueueItem> {
        val listed = queue().mapNotNullTo(HashSet()) { it.entry?.id }
        for (entry in entries) if (entry.id !in listed) enqueue(entry)
        return queue()
    }

    @Throws(Exception::class)
    suspend fun deleteAll(ids: List<String>) {
        store.batch { for (id in ids) delete(id) }
    }

    private suspend fun <T> inParallel(entries: List<Entry>, change: suspend (Entry) -> T): List<T> =
        entries.chunked(SYNC_PARALLEL).flatMap { chunk -> coroutineScope { chunk.map { async { change(it) } }.awaitAll() } }

    /** Archives an article known only by its id (when a listened article finishes). */
    @Throws(Exception::class)
    suspend fun archive(id: String) {
        val entry = store.entry(id) ?: runCatching { api.entry(id) }.getOrNull() ?: return
        update(entry, archived = true)
    }

    @Throws(Exception::class)
    suspend fun delete(id: String) {
        store.removeEntry(id)
        store.amendPages(id) { null }
        offlineOr(Change.Delete(id), { }) { api.delete(id) }
    }

    @Throws(Exception::class)
    suspend fun progress(id: String, fraction: Double? = null, paragraph: Int? = null) {
        // The summary alone: rewriting (and sealing) the article's text for a position isn't needed.
        store.summary(id)?.let { kept ->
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
    suspend fun paragraphs(id: String): List<String> = withContext(storeDispatcher) { paragraphsNow(id) }

    private suspend fun paragraphsNow(id: String): List<String> = try {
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

    /**
     * Keeps the sentence being read aloud as a highlight, for the lock screen, the car and the
     * headphones: null when no article is being read. Asking again for the same sentence gives back
     * the highlight already made. Works offline like any highlight.
     */
    @Throws(Exception::class)
    suspend fun highlightListening(state: ListenState): Annotation? {
        val entryId = (state.track as? Track.Article)?.entryId ?: return null
        val narration = state.narration
        val sentence = narration.sentence ?: return null
        if (narration.status == NarrationStatus.Idle || narration.text.isEmpty()) return null
        // The article's paragraphs give the quote its context; the one being read stands in without them.
        val texts = runCatching { paragraphs(entryId) }.getOrNull()?.takeIf { it.getOrNull(narration.paragraph) == narration.text }
            ?: (List(narration.paragraph) { "" } + narration.text)
        val selection = ArticleText.selection(texts, narration.paragraph, sentence) ?: return null
        annotations(entryId).firstOrNull { it.quote == selection.quote }?.let { return it }
        return highlight(entryId, selection)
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
        store.updateSyncNotes { it.copy(unsynced = it.unsynced - entryId) }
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
        val removed = if (item.id.startsWith("local-")) syncLock.withLock {
            store.updateChanges { changes ->
                changes.filterNot { change ->
                    change is Change.Enqueue && (
                        item.entry?.id?.let { it == change.entryId } == true ||
                            item.artifact?.id?.let { it == change.artifactId } == true
                        )
                }
            }
            // Sync may have finished an enqueue while we waited: remove its real server ID too.
            val current = store.queue().orEmpty()
            val serverItem = current.firstOrNull { queued ->
                !queued.id.startsWith("local-") && (
                    item.entry?.id?.let { it == queued.entry?.id } == true ||
                        item.artifact?.id?.let { it == queued.artifact?.id } == true
                    )
            }
            store.putQueue(current.filterNot { it.id == item.id || it.id == serverItem?.id })
            serverItem
        } else {
            store.putQueue(store.queue().orEmpty().filterNot { it.id == item.id })
            item
        }
        if (removed != null) offlineOr(Change.Dequeue(removed.id), { }) { api.dequeue(removed.id) }
        return queue()
    }

    // Speech

    /**
     * An article's speech plan: the copy kept offline when there is one for [voice], or pages from
     * the instance, falling back to the copy when the instance cannot be reached.
     */
    fun plans(entryId: String): PlanSource {
        // Asked for the whole plan once already (it may be too large to send at once).
        var askedWhole = false
        return PlanSource { voice, from ->
            withContext(storeDispatcher) {
                val kept = store.plan(entryId, voice)?.page
                if (kept != null) return@withContext kept.from(from)
                try {
                    if (from > 0 && !askedWhole) {
                        askedWhole = true
                        // Listening goes on past the first page: the rest comes in one request, kept with
                        // the article, rather than a request (waking the radio) every few paragraphs.
                        val whole = try { api.speechAll(entryId, voice) } catch (error: WallabyException) { if (error.unreachable) throw error else null }
                        if (whole is Fetched.Fresh) {
                            store.putPlan(entryId, voice, StoredPlan(whole.value, whole.etag))
                            return@withContext whole.value.from(from)
                        }
                    }
                    api.speech(entryId, voice, from)
                } catch (error: WallabyException) {
                    if (!error.unreachable) throw error
                    throw WallabyException("This article’s voice isn’t saved for offline listening.", 0, "offline")
                }
            }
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

    // Saving

    /**
     * Saves [url] with [tags]. With no connection the link is kept on the phone and sent with the
     * next sync, and this returns null: the reader is told it is saved on the phone.
     */
    @Throws(Exception::class)
    suspend fun save(url: String, tags: List<String> = emptyList()): SaveResult? =
        offlineOr(Change.Save(url, tags), offline = { null }) { api.save(url, tags) }

    /** Links saved with no connection, oldest first, until they reach the instance. */
    fun waitingLinks(): List<String> = store.changes().filterIsInstance<Change.Save>().map { it.url }

    /** Links saved with no connection that the instance refused once they were sent (the page does not exist, say). */
    /** Queues [url] to be saved at the next sync, as if saved offline (links another app kept for us). */
    fun keepToSave(url: String, tags: List<String>) = store.addChange(Change.Save(url, tags))

    fun refusedLinks(): List<RefusedLink> = store.syncNotes().refusedLinks

    fun dismissRefusedLinks() {
        store.updateSyncNotes { it.copy(refusedLinks = emptyList()) }
    }

    // Sync

    /**
     * Replays changes made offline. Stops at the first that cannot reach the instance; drops ones it
     * refuses. Changes made while it runs stay queued for the next sync: the queue is only ever
     * rewritten by removing what was sent (see [OfflineStore.updateChanges]).
     */
    @Throws(Exception::class)
    suspend fun sync(): Boolean = syncLock.withLock {
        val pending = store.changes().toMutableList()
        // Sent or dropped since the queue was last saved, and highlight ids the instance gave.
        val done = mutableListOf<Change>()
        val renames = mutableListOf<Pair<String, String>>()
        fun save() {
            if (done.isEmpty() && renames.isEmpty()) return
            val edited = mutableListOf<Change.EditAnnotation>()
            store.updateChanges { current ->
                val left = current.toMutableList()
                for (change in done) {
                    val serverId = (change as? Change.AddAnnotation)?.let { add -> renames.firstOrNull { it.first == add.localId }?.second }
                    if (change !is Change.AddAnnotation || serverId == null) {
                        left.remove(change)
                        continue
                    }
                    // A highlight sent while the reader changed it: the queued one was edited (its
                    // note folded in) or deleted (folded away). Either now applies to the sent one.
                    val at = left.indexOfFirst { it is Change.AddAnnotation && it.localId == change.localId }
                    when {
                        at < 0 -> left += Change.DeleteAnnotation(serverId, change.entryId)
                        left[at] == change -> left.removeAt(at)
                        else -> Change.EditAnnotation(serverId, change.entryId, (left[at] as Change.AddAnnotation).text.orEmpty()).also { left[at] = it; edited += it }
                    }
                }
                renames.fold(left.toList()) { list, (from, to) -> list.map { it.renamed(from, to) } }
            }
            // The kept copy shows the note as the reader left it, not as it was sent.
            for (edit in edited) keepAnnotations(edit.entryId) { list -> list.map { if (it.id == edit.annotationId) it.copy(text = edit.text.ifEmpty { null }) else it } }
            done.clear()
            renames.clear()
        }
        while (pending.isNotEmpty()) {
            val run = independentRun(pending)
            val outcomes = if (run.size == 1) listOf(send(run[0])) else coroutineScope { run.map { async { send(it) } }.awaitAll() }
            var later = false
            for ((change, outcome) in run.zip(outcomes)) {
                when (outcome) {
                    is Sent -> if (change is Change.AddAnnotation && outcome.id != null) {
                        for (i in pending.indices) pending[i] = pending[i].renamed(change.localId, outcome.id)
                        renames += change.localId to outcome.id
                    }
                    // Deleted on the server, or no longer valid: the server's state wins.
                    is Refused -> when (change) {
                        is Change.AddAnnotation -> refused(change)
                        is Change.Save -> refused(change, outcome.reason)
                        else -> Unit
                    }
                    is Later -> { failed(change, outcome.error); later = true; continue }
                }
                pending.remove(change)
                done += change
                sentOrDropped(change, outcome)
            }
            // Sending a highlight twice would make two, so the queue is saved straight after one;
            // the other changes come to the same thing when sent again.
            if (later || run.any { it is Change.AddAnnotation } || pending.isEmpty()) save()
            if (later) return@withLock false
        }
        save()
        store.updateSyncNotes { notes -> notes.copy(pendingSince = if (store.changes().isEmpty()) null else notes.pendingSince, failure = null) }
        true
    }

    private sealed interface Outcome
    private class Sent(val id: String?) : Outcome
    private class Refused(val reason: String) : Outcome
    private class Later(val error: WallabyException) : Outcome

    /**
     * Whether the instance's API refused a change for good: a 4xx with one of its error codes.
     * A redirect or an answer without a code comes from something in front of it (a sign-in
     * proxy, a misconfigured address) and a 401/403/408/425/429 can pass, so those are tried again.
     */
    private fun refusal(error: WallabyException): Boolean =
        error.status in 400..499 && error.status !in RETRY_LATER && error.code != null

    /** Counts how often the same change has failed in a row, so one the instance keeps failing on can be shown. */
    private fun failed(change: Change, error: WallabyException) {
        val key = change.key()
        var failure: SyncFailure? = null
        store.updateSyncNotes { notes ->
            val attempts = notes.failure?.takeIf { it.change == key && (it.status == 0) == error.unreachable }?.attempts?.plus(1) ?: 1
            failure = SyncFailure(key, change.kind(), error.status, error.message.orEmpty(), error.requestId, attempts, store.time())
            notes.copy(failure = failure)
        }
        val attempts = failure!!.attempts
        if (!error.unreachable) Diagnostics.warn("sync.failed", error, "${change.kind()} attempt=$attempts")
    }

    private fun sentOrDropped(change: Change, outcome: Outcome) {
        if (outcome is Refused) Diagnostics.warn("sync.refused", detail = change.kind())
        store.updateSyncNotes { notes -> if (notes.failure?.change == change.key()) notes.copy(failure = null) else notes }
    }

    /**
     * A change the instance has failed on [STUCK_AFTER] times in a row (not just an unreachable
     * instance or a busy one): it holds back every change after it, so the reader is told and can
     * drop it. Null otherwise.
     */
    fun stuckChange(): StuckChange? {
        val failure = store.syncNotes().failure ?: return null
        // Unreachable, rate-limited or a rejected token is not a problem with this change.
        if (failure.status == 0 || failure.status in WAITS || failure.attempts < STUCK_AFTER) return null
        if (store.changes().none { it.key() == failure.change }) return null
        return StuckChange(failure.kind, failure.reason, failure.requestId)
    }

    /** Drops the change [stuckChange] names; the ones after it are sent at the next sync. */
    fun discardStuckChange() {
        val failure = store.syncNotes().failure ?: return
        store.updateChanges { pending -> pending.firstOrNull { it.key() == failure.change }?.let { pending - it } ?: pending }
        store.updateSyncNotes { it.copy(failure = null) }
        Diagnostics.info("sync.discarded", failure.kind)
    }


    /** What a bug report needs about syncing: the changes waiting, by kind, since when, and the last failure. No content. */
    fun syncReport(): List<String> {
        val pending = store.changes()
        val notes = store.syncNotes()
        val now = store.time()
        fun ago(at: Long) = "${(now - at) / 60_000} min ago"
        return buildList {
            add(if (pending.isEmpty()) "Nothing waiting to be sent" else "Waiting: " + pending.groupingBy { it.kind() }.eachCount().entries.joinToString { "${it.value} ${it.key}" })
            notes.pendingSince?.takeIf { pending.isNotEmpty() }?.let { add("Oldest waiting change made ${ago(it)}") }
            notes.failure?.let { add("Last failure: ${it.kind}, ${if (it.status == 0) "unreachable" else "HTTP ${it.status}"}, ${it.attempts} in a row, ${ago(it.at)}" + (it.requestId?.let { id -> ", request $id" } ?: "")) }
            if (notes.refusedLinks.isNotEmpty()) add("Links the instance would not save: ${notes.refusedLinks.size}")
            val unsynced = notes.unsynced.values.sumOf { it.size }
            if (unsynced > 0) add("Highlights that could not be placed: $unsynced")
        }
    }

    /** The instance's version, or why it isn't known. */
    suspend fun serverVersion(): String = try {
        api.serverVersion()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        "unknown (${Diagnostics.describe(error)})"
    }

    private suspend fun send(change: Change): Outcome = try {
        Sent(apply(change))
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: WallabyException) {
        if (refusal(error)) Refused(error.message ?: "The instance refused it (HTTP ${error.status}).") else Later(error)
    }

    /**
     * The changes at the head of [pending] that can be sent at the same time: up to [SYNC_PARALLEL]
     * article updates, progress and review answers, each about a different article or highlight.
     * Anything else (highlights, the queue, deleting) goes alone, in order.
     */
    private fun independentRun(pending: List<Change>): List<Change> {
        val run = mutableListOf<Change>()
        val subjects = mutableSetOf<String>()
        for (change in pending) {
            val subject = when (change) {
                is Change.Update -> change.entryId
                is Change.Progress -> change.entryId
                is Change.Review -> "review:" + change.annotationId
                is Change.Save -> "save:" + change.url
                else -> null
            }
            if (subject == null) return run.ifEmpty { listOf(change) }
            if (!subjects.add(subject) || run.size == SYNC_PARALLEL) break
            run += change
        }
        return run
    }

    /**
     * Keeps the listen queue, the newest unread and the starred articles, with their speech plans
     * for [voice]. [prepareVoice] fetches a voice the plans need that the app does not ship (the
     * Chinese one), once, so those articles can be heard offline too.
     *
     * With [images], the pictures of articles fetched now are kept too, within [IMAGE_BYTES] each and
     * [ARTICLE_IMAGE_BYTES] an article. Articles come [BATCH] to a request; their paragraphs,
     * highlights, images and plans [PARALLEL] articles at a time. Only this coroutine writes to the store.
     */
    @Throws(Exception::class)
    suspend fun prefetch(voice: String, unread: Int = 30, withVoice: Boolean = true, images: Boolean = true, prepareVoice: (suspend (ModelDownload) -> Unit)? = null): PrefetchReport =
        withContext(storeDispatcher) { prefetchNow(voice, unread, withVoice, images, prepareVoice) }

    private suspend fun prefetchNow(voice: String, unread: Int, withVoice: Boolean, images: Boolean, prepareVoice: (suspend (ModelDownload) -> Unit)?): PrefetchReport {
        sync()
        // What changed on other devices reaches the kept copies (and the phone's search) first.
        try { catchUpKept() } catch (error: WallabyException) { if (error.unreachable) throw error }
        val queue = queue()
        // Queued articles survive the eviction a write may cause while this runs.
        store.pinned = queue.mapNotNull { it.entry?.id }.toSet()
        val ids = LinkedHashSet<String>()
        queue.mapNotNullTo(ids) { it.entry?.id }
        api.entries(LibraryView.Unread, perPage = unread.coerceIn(1, 100)).items.mapTo(ids) { it.id }
        api.entries(LibraryView.Starred, perPage = 30).items.mapTo(ids) { it.id }

        var articles = 0
        // Articles whose text came now, and those asked about (whose pictures may still be missing).
        val fetched = mutableSetOf<String>()
        val asked = mutableSetOf<String>()
        // Highlights still to send keep the phone's list of them.
        val notesPending = store.changes().filter { it.highlightId != null }.mapNotNull { it.entryOf() }.toSet()
        for (chunk in ids.filterNot { store.isFresh(it, DAY_MS) }.chunked(BATCH)) {
            // One request per batch brings text, paragraphs and highlights; text the phone already
            // keeps (with its paragraphs) comes again only when it changed.
            val known = chunk.mapNotNull { id ->
                store.summary(id)?.contentVersion?.takeIf { store.hasText(id) && store.hasParagraphs(id) }?.let { id to it }
            }.toMap()
            val copies = api.offlineCopies(chunk, known)
            store.batch {
                for (copy in copies) {
                    val id = copy.entry.id
                    asked += id
                    store.putEntry(copy.entry)
                    copy.paragraphs?.let { store.putParagraphs(id, it) }
                    if (id !in notesPending) store.putAnnotations(id, copy.annotations)
                    if (copy.entry.content != null) {
                        fetched += id
                        articles++
                    }
                }
            }
        }

        var plans = 0
        var failed = 0
        var voiceAllowed = withVoice
        val voicesReady = mutableSetOf<String>()
        for (group in ids.filter { store.hasEntry(it) }.chunked(PARALLEL)) {
            val downloads = coroutineScope {
                group.map { id ->
                    val wantsPlan = voiceAllowed && speechLanguageOf(store.summary(id)?.language) != null
                    val kept = if (wantsPlan) store.plan(id, voice) else null
                    val pictures = if (images && (id in fetched || id in asked && !store.hasImages(id))) store.entry(id)?.let(ArticleImages::sources).orEmpty() else emptyList()
                    async { download(id, plan = wantsPlan, voice, kept, pictures) }
                }.awaitAll()
            }
            store.batch {
                for (download in downloads) {
                    if (download.images.isNotEmpty()) store.putImages(download.id, download.images)
                    download.plan?.let { store.putPlan(download.id, voice, it); plans++ }
                }
            }
            for (download in downloads) {
                when (download.error?.code) {
                    null -> {}
                    // Plans need Wallaby Plus or a natural voice on the instance; articles are still kept.
                    "plan_required", "unavailable" -> voiceAllowed = false
                    else -> failed++
                }
                val model = if (voiceAllowed) store.plan(download.id, voice)?.page?.download else null
                if (model != null && prepareVoice != null && voicesReady.add(model.model.sha256 + model.voice.sha256)) {
                    try { prepareVoice(model) } catch (cancelled: CancellationException) { throw cancelled } catch (error: Exception) { Diagnostics.warn("prefetch.voice_failed", error); failed++ }
                }
            }
        }
        queue.mapNotNull { it.artifact?.takeIf { artifact -> artifact.ready && artifact.kind == "audio_overview" } }.forEach { artifact ->
            runCatching { overviewPlans(artifact.id) }
        }
        store.evict(keep = queue.mapNotNull { it.entry?.id }.toSet())
        Diagnostics.info("prefetch.done", "articles=$articles plans=$plans failed=$failed")
        return PrefetchReport(articles, plans, failed)
    }

    /** What [prefetch] fetched for one article, for the caller to write to the store. */
    private class Download(val id: String, val images: Map<String, String>, val plan: StoredPlan?, val error: WallabyException?)

    /**
     * Fetches, without writing, an article's pictures and its plan when it changed since [kept].
     * Losing the connection is thrown; other failures come back in [Download.error].
     */
    private suspend fun download(id: String, plan: Boolean, voice: String, kept: StoredPlan?, pictures: List<String>): Download {
        val images = keepImages(pictures)
        if (!plan) return Download(id, images, null, null)
        return try {
            Download(id, images, fetchPlan(id, voice, kept), null)
        } catch (error: WallabyException) {
            if (error.unreachable) throw error
            Download(id, images, null, error)
        }
    }

    /** The first [MAX_IMAGES] of [addresses] that can be fetched, as `data:` URIs, within the size limits. */
    private suspend fun keepImages(addresses: List<String>): Map<String, String> {
        val kept = LinkedHashMap<String, String>()
        var total = 0L
        for (address in addresses.take(MAX_IMAGES)) {
            val left = ARTICLE_IMAGE_BYTES - total
            if (left <= 0) break
            val copy = api.image(address, minOf(IMAGE_BYTES.toLong(), left).toInt()) ?: continue
            kept[address] = copy
            total += copy.length * 3L / 4
        }
        return kept
    }

    /** Fetches an article's whole plan, paging when it is too large to send at once; null when [kept] is current. */
    private suspend fun fetchPlan(id: String, voice: String, kept: StoredPlan?): StoredPlan? {
        try {
            return when (val fetched = api.speechAll(id, voice, kept?.etag)) {
                Fetched.NotModified -> null
                is Fetched.Fresh -> StoredPlan(fetched.value, fetched.etag)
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
        return StoredPlan(SpeechPlanPage(first.model, first.voice, first.sampleRate, first.paragraphCount, 0, paragraphs, first.language, first.download))
    }

    /** Disconnecting forgets everything kept offline. */
    fun clear() = store.clear()

    /**
     * The instance refused the token (revoked, or the password was reset): everything kept goes,
     * except the changes still to send, which are sent once the phone connects to it again.
     */
    fun clearKeepingChanges() = store.clear(keepChangesFor = api.owner)

    /** How many changes made offline haven't reached the instance, to mention before disconnecting. */
    fun unsentChanges(): Int = store.changes().size

    /** Sends [change]; for a highlight made offline, returns the id the instance gave it. */
    private suspend fun apply(change: Change): String? {
        when (change) {
            is Change.Update -> api.update(change.entryId, change.archived, change.starred, addTags = change.addTags, removeTags = change.removeTags)
            is Change.Progress -> api.progress(change.entryId, change.fraction, change.paragraph)
            is Change.Enqueue -> {
                val fresh = api.enqueue(change.entryId, change.artifactId, change.next)
                store.putQueue(store.queue().orEmpty().map { item ->
                    if (item.id.startsWith("local-") && (
                            change.entryId?.let { it == item.entry?.id } == true ||
                                change.artifactId?.let { it == item.artifact?.id } == true
                            )) fresh else item
                })
            }
            is Change.Dequeue -> api.dequeue(change.itemId)
            is Change.Delete -> api.delete(change.entryId)
            is Change.AddAnnotation -> {
                val fresh = api.highlight(change.entryId, change.quote, change.prefix, change.suffix, change.text)
                // Kept for a screen still holding the local id; the newest few hundred are enough.
                store.updateSyncNotes { it.copy(serverIds = (it.serverIds + (change.localId to fresh.id)).entries.toList().takeLast(SERVER_IDS_KEPT).associate { (local, server) -> local to server }) }
                keepAnnotations(change.entryId) { list -> list.map { if (it.id == change.localId) fresh else it } }
                return fresh.id
            }
            is Change.EditAnnotation -> api.updateAnnotation(change.annotationId, change.text)
            is Change.DeleteAnnotation -> api.deleteAnnotation(change.annotationId)
            is Change.Review -> api.answerReview(change.annotationId, ReviewResult.entries.firstOrNull { it.wire == change.result } ?: ReviewResult.Again)
            is Change.Save -> api.save(change.url, change.tags)
        }
        return null
    }

    /** A highlight made offline that the instance would not take: drop it and remember its words for the reader. */
    private fun refused(change: Change.AddAnnotation) {
        keepAnnotations(change.entryId) { list -> list.filterNot { it.id == change.localId } }
        store.updateSyncNotes { notes -> notes.copy(unsynced = notes.unsynced + (change.entryId to notes.unsynced[change.entryId].orEmpty() + change.quote)) }
    }

    /** A link saved offline that the instance would not save: remember it, with the reason, for the reader. */
    private fun refused(change: Change.Save, reason: String) {
        store.updateSyncNotes { notes -> notes.copy(refusedLinks = (notes.refusedLinks.filterNot { it.url == change.url } + RefusedLink(change.url, reason)).takeLast(20)) }
    }

    /** Tells a change apart from others while it waits, without keeping what it says. */
    private fun Change.key(): String = "${kind()}:${toString().hashCode().toUInt().toString(16)}"

    private fun Change.kind(): String = when (this) {
        is Change.Update -> "article change"
        is Change.Progress -> "reading position"
        is Change.Enqueue -> "add to listening queue"
        is Change.Dequeue -> "remove from listening queue"
        is Change.Delete -> "deletion"
        is Change.AddAnnotation -> "new highlight"
        is Change.EditAnnotation -> "highlight note"
        is Change.DeleteAnnotation -> "highlight deletion"
        is Change.Save -> "saved link"
        is Change.Review -> "review answer"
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
        /** Continue reading: how many, its kept page, and what counts as started and not finished (as on the instance). */
        const val CONTINUE = 5
        const val READING_PAGE = "reading"
        const val READING_STARTED = 0.02
        const val READING_FINISHED = 0.95
        const val PAGE = 20
        /** Articles asked for in one request when keeping them offline. */
        const val BATCH = 20
        /** Articles whose paragraphs and plans are fetched at the same time. */
        const val PARALLEL = 3
        /** Answers to a change that mean "not now" rather than "never": the token, a timeout, a rate limit. */
        val RETRY_LATER = setOf(401, 403, 408, 425, 429)
        /** Answers that say "not now" rather than "not this change". */
        val WAITS = setOf(401, 408, 425, 429)
        /** Changes made offline sent at the same time, when they are about different articles. */
        const val SYNC_PARALLEL = 4
        /** Failures in a row, with the instance answering, before a change counts as stuck. */
        const val STUCK_AFTER = 3
        const val SERVER_IDS_KEPT = 300
        /** Articles the instance looks up in one request (`?ids=`). */
        const val IDS_PER_REQUEST = 100
        /** How often the kept articles are compared with the instance, at most. */
        val KEPT_REFRESH = 5.minutes
        /** How much of an article's text the phone's search indexes. */
        const val SEARCHABLE_TEXT = 20_000
        /** Limits on the images kept with an article for reading offline. */
        const val MAX_IMAGES = 12
        const val IMAGE_BYTES = 1_500_000
        const val ARTICLE_IMAGE_BYTES = 6_000_000L
        const val LOCAL = "local-"
        const val DAY_MS = 24L * 60 * 60 * 1000
    }
}

/** The plan's paragraphs from [from], as a page the narrator reads. */
private fun SpeechPlanPage.from(from: Int): SpeechPlanPage =
    SpeechPlanPage(model, voice, sampleRate, paragraphCount, from, paragraphs.filter { it.index >= from }, language, download)

/** A kept article for the phone's search (Spotlight on iOS). */
data class SearchableArticle(val id: String, val title: String, val site: String, val text: String, val highlights: List<String>, val tags: List<String>)
