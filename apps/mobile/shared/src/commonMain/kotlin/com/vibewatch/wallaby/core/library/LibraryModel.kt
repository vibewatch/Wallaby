package com.vibewatch.wallaby.core.library

import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.ReadingLength
import com.vibewatch.wallaby.core.api.LibraryOrder
import com.vibewatch.wallaby.core.api.EntryPage
import com.vibewatch.wallaby.core.api.LibraryTag
import com.vibewatch.wallaby.core.offline.RefusedLink
import com.vibewatch.wallaby.core.offline.StuckChange
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

data class LibraryState(
    val view: LibraryView = LibraryView.Unread,
    val query: String = "",
    /** Only articles with this tag, or all of them. */
    val tag: LibraryTag? = null,
    /** Only articles from this site (a domain such as `example.com`), or from all. */
    val site: String? = null,
    val order: LibraryOrder = LibraryOrder.Newest,
    /** Only articles of this reading time, or of any. */
    val length: ReadingLength? = null,
    val items: List<Entry> = emptyList(),
    val page: Int = 0,
    val perPage: Int = 30,
    val total: Int = 0,
    val hasMore: Boolean = true,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val error: String? = null,
    /** Showing the articles kept on the phone, because the instance could not be reached. */
    val offline: Boolean = false,
    /** Links saved with no connection that haven't reached the instance yet. */
    val waiting: List<String> = emptyList(),
    /** Links saved with no connection that the instance refused once they were sent, with its reasons. */
    val refused: List<RefusedLink> = emptyList(),
    /** A change the instance keeps failing on, holding back the ones after it. */
    val stuck: StuckChange? = null,
    /** Continue reading, above the Unread list (not over a search or a filter): started, not finished. */
    val reading: List<Entry> = emptyList(),
)

/** One page of a library list, as the list asks for it. */
data class LibraryRequest(
    val view: LibraryView,
    val query: String,
    val page: Int,
    val tag: LibraryTag?,
    val site: String?,
    val order: LibraryOrder,
    val length: ReadingLength?,
)

/**
 * The library list: a view or a search, of one tag or all, paged in as the reader scrolls. Shared by
 * the apps. A list with a [kept] first page shows it at once and refreshes it from the instance.
 * [waiting] gives the links saved offline that are yet to be sent, listed above the articles, and
 * [reading] the articles to continue, above Unread.
 */
class LibraryModel(
    private val scope: CoroutineScope,
    private val kept: (view: LibraryView, tag: LibraryTag?, site: String?) -> EntryPage? = { _, _, _ -> null },
    private val waiting: () -> List<String> = { emptyList() },
    private val refused: () -> List<RefusedLink> = { emptyList() },
    private val dismissRefused: () -> Unit = {},
    private val stuck: () -> StuckChange? = { null },
    private val discardStuck: () -> Unit = {},
    private val reading: suspend () -> List<Entry> = { emptyList() },
    /** The order chosen for a view before, kept on the phone; and where to keep a new choice. */
    private val savedOrder: (LibraryView) -> LibraryOrder = { LibraryOrder.Newest },
    private val saveOrder: (LibraryView, LibraryOrder) -> Unit = { _, _ -> },
    private val clock: TimeSource = TimeSource.Monotonic,
    private val load: suspend (LibraryRequest) -> EntryPage,
) {
    private val mutableState = MutableStateFlow(LibraryState())
    val state: StateFlow<LibraryState> = mutableState

    // Each new list request supersedes the previous one; a late response for an old view is dropped.
    private var generation = 0

    init {
        mutableState.update { it.copy(order = savedOrder(it.view)) }
        reload()
    }

    fun select(view: LibraryView) {
        if (view == mutableState.value.view && mutableState.value.query.isEmpty()) return
        mutableState.update { it.copy(view = view, query = "", order = savedOrder(view)) }
        reload()
    }

    /** Orders the list, and remembers the order for this view. */
    fun order(order: LibraryOrder) {
        if (order == mutableState.value.order) return
        mutableState.update { it.copy(order = order) }
        saveOrder(mutableState.value.view, order)
        reload()
    }

    /** Shows only articles of [length], or of any reading time when it is null. */
    fun filterLength(length: ReadingLength?) {
        if (length == mutableState.value.length) return
        mutableState.update { it.copy(length = length) }
        reload()
    }

    fun search(query: String) {
        mutableState.update { it.copy(query = query) }
        reload()
    }

    /** Shows only articles with [tag], or all of them when it is null. */
    fun filter(tag: LibraryTag?) {
        if (tag?.label == mutableState.value.tag?.label) return
        mutableState.update { it.copy(tag = tag) }
        reload()
    }

    /** Shows only articles from [site] (a domain), or from every site when it is null. */
    fun filterSite(site: String?) {
        val domain = site?.removePrefix("www.")
        if (domain == mutableState.value.site) return
        mutableState.update { it.copy(site = domain) }
        reload()
    }

    fun refresh() = reload(refreshing = true)

    /** The reader dropped the change the instance keeps failing on: the ones after it are sent now. */
    fun discardStuck() {
        runCatching { discardStuck.invoke() }
        mutableState.update { it.copy(stuck = null) }
        refresh()
    }

    /** The reader has seen which offline saves were refused. */
    fun dismissRefused() {
        runCatching { dismissRefused.invoke() }
        mutableState.update { it.copy(refused = emptyList()) }
    }

    fun loadMore() {
        val current = mutableState.value
        if (current.loading || current.refreshing || !current.hasMore) return
        // The page is worked out from what is already listed, not counted up: archiving or deleting an
        // entry moves every later one up a place on the server, and the next page would skip one.
        // Entries already listed are filtered out of the answer.
        fetch(page = current.items.size / current.perPage + 1, refreshing = false, request = generation)
    }

    /** Reflects a change made in the reader without refetching the list. */
    fun replace(entry: Entry) {
        mutableState.update { state ->
            val stillListed = when (state.view) {
                LibraryView.Unread -> !entry.archived
                LibraryView.Archive -> entry.archived
                LibraryView.Starred -> entry.starred
                LibraryView.All -> true
            } || state.query.isNotEmpty()
            val stillTagged = (state.tag == null || entry.tags.any { Tags.same(it, state.tag.label) }) &&
                (state.site == null || entry.domain?.contains(state.site, ignoreCase = true) == true)
            val items = if (stillListed && stillTagged) state.items.map { if (it.id == entry.id) entry.copy(content = null) else it } else state.items.filterNot { it.id == entry.id }
            // Archived or finished: no longer one to continue.
            val reading = if (entry.archived) state.reading.filterNot { it.id == entry.id } else state.reading.map { if (it.id == entry.id) entry.copy(content = null) else it }
            state.copy(items = items, total = state.total - (state.items.size - items.size), reading = reading)
        }
    }

    /**
     * The article listed after [id], to read next once it is archived: the next one not archived,
     * or null when [id] isn't listed (opened from the queue, a search result elsewhere) or is last.
     */
    fun after(id: String): Entry? {
        val items = mutableState.value.items
        val at = items.indexOfFirst { it.id == id }
        if (at < 0) return null
        return items.drop(at + 1).firstOrNull { !it.archived }
    }

    /** Reflects reading done in the reader; the server likewise only moves progress forward. */
    fun progressed(id: String, fraction: Double) {
        mutableState.update { state ->
            state.copy(
                items = state.items.map { if (it.id == id && fraction > it.readingProgress) it.copy(readingProgress = fraction) else it },
                // Just read: first to continue, until it is read to the end.
                reading = run {
                    val others = state.reading.filterNot { it.id == id }
                    val read = (state.reading + state.items).firstOrNull { it.id == id }?.let { it.copy(readingProgress = maxOf(fraction, it.readingProgress), content = null) }
                    if (read == null || read.archived || read.readingProgress <= 0.02 || read.readingProgress >= 0.95) others else (listOf(read) + others).take(5)
                },
            )
        }
    }

    fun remove(id: String) {
        mutableState.update { state -> state.copy(items = state.items.filterNot { it.id == id }, total = (state.total - 1).coerceAtLeast(0), reading = state.reading.filterNot { it.id == id }) }
    }

    private fun reload(refreshing: Boolean = false) {
        generation += 1
        if (refreshing) return fetch(page = 1, refreshing = true, request = generation)
        val current = mutableState.value
        val shown = if (current.query.isEmpty() && current.order == LibraryOrder.Newest && current.length == null) runCatching { kept(current.view, current.tag, current.site) }.getOrNull()?.takeIf { it.items.isNotEmpty() } else null
        mutableState.update { it.copy(items = shown?.items.orEmpty(), page = 0, total = shown?.total ?: 0, hasMore = shown == null) }
        fetch(page = 1, refreshing = shown != null, request = generation)
    }

    /**
     * The app came back to the foreground: the list is fetched again without a spinner (a link was
     * shared from another app, or articles were archived on another device), unless it was loaded in
     * the last [RESUME_AFTER] or is loading now. Rows already shown stay until the answer comes.
     */
    fun resumed() {
        val current = mutableState.value
        if (current.loading || current.refreshing || current.page == 0) return
        if (lastLoaded?.let { it.elapsedNow() < RESUME_AFTER } == true) return
        generation += 1
        fetch(page = 1, refreshing = false, request = generation, quiet = true)
    }

    private var lastLoaded: TimeMark? = null

    private fun fetch(page: Int, refreshing: Boolean, request: Int, quiet: Boolean = false) {
        if (page == 1) lastLoaded = clock.markNow()
        if (!quiet) mutableState.update { it.copy(loading = !refreshing, refreshing = refreshing, error = null) }
        val view = mutableState.value.view
        val query = mutableState.value.query
        val tag = mutableState.value.tag
        val site = mutableState.value.site
        val order = mutableState.value.order
        val length = mutableState.value.length
        if (page == 1) scope.launch {
            val shown = if (view == LibraryView.Unread && query.isBlank() && tag == null && site == null && length == null) runCatching { reading() }.getOrNull() else emptyList()
            if (request == generation && shown != null) mutableState.update { it.copy(reading = shown) }
        }
        scope.launch {
            try {
                val result = load(LibraryRequest(view, query, page, tag, site, order, length))
                if (request != generation) return@launch
                mutableState.update { state ->
                    val items = when {
                        // A quiet refresh keeps the pages scrolled to below the first: the rows after the
                        // last one the fresh first page still lists (rows above it that it no longer lists
                        // were archived or deleted meanwhile).
                        quiet && state.page > 1 && !result.offline -> {
                            val fresh = result.items.mapTo(HashSet()) { it.id }
                            val last = state.items.indexOfLast { it.id in fresh }
                            result.items + state.items.drop(if (last < 0) state.perPage else last + 1).filter { it.id !in fresh }
                        }
                        page == 1 -> result.items
                        else -> state.items + result.items.filter { new -> state.items.none { it.id == new.id } }
                    }
                    val shownPage = if (quiet && state.page > 1 && !result.offline) state.page else result.page
                    state.copy(items = items, page = shownPage, perPage = result.perPage, total = result.total, hasMore = result.hasMore && !result.offline, loading = false, refreshing = false, offline = result.offline, waiting = runCatching { waiting() }.getOrDefault(state.waiting), refused = runCatching { refused() }.getOrDefault(state.refused), stuck = runCatching { stuck() }.getOrDefault(state.stuck))
                }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (request != generation) return@launch
                // A quiet refresh that fails leaves the list as it was.
                if (quiet) return@launch
                mutableState.update { it.copy(loading = false, refreshing = false, error = error.message ?: "The library could not load.", waiting = runCatching { waiting() }.getOrDefault(it.waiting), refused = runCatching { refused() }.getOrDefault(it.refused), stuck = runCatching { stuck() }.getOrDefault(it.stuck)) }
            }
        }
    }

    private companion object {
        /** A list loaded this recently is not fetched again when the app comes back. */
        val RESUME_AFTER = 30.seconds
    }
}
