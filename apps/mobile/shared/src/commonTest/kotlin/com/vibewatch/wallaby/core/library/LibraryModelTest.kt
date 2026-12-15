package com.vibewatch.wallaby.core.library

import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.WallabyApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.EntryPage
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.ReadingLength
import com.vibewatch.wallaby.core.api.LibraryOrder

class LibraryModelTest {
    // The server's unread list, which the test changes as the reader archives.
    private val server = (1..31).map { "e$it" }.toMutableList()

    private val api = WallabyApi(Connection("https://wallaby.example.com", "wby_token")) { _, url, _, _ ->
        val query = url.substringAfter("?").split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
        val page = query.getValue("page").toInt()
        val perPage = query.getValue("perPage").toInt()
        val items = server.drop((page - 1) * perPage).take(perPage).joinToString(",") { id ->
            """{"id":"$id","url":"https://example.com/$id","title":"$id","tags":[]}"""
        }
        HttpResponse(200, """{"items":[$items],"page":$page,"perPage":$perPage,"total":${server.size}}""")
    }

    @Test fun archivingAnEntryDoesNotMakeTheNextPageSkipOne() = runTest(UnconfinedTestDispatcher()) {
        val model = LibraryModel(backgroundScope) { request -> api.entries(request.view, request.query, request.page, tag = request.tag?.slug, site = request.site, order = request.order, length = request.length) }
        suspend fun settled() = model.state.first { !it.loading && !it.refreshing }
        assertEquals(30, settled().items.size)

        // Archived in the reader: gone from the server's unread list and from the screen.
        server.remove("e5")
        model.remove("e5")
        model.loadMore()

        // e31 moved up onto the first page on the server; it must still be listed.
        assertEquals((1..31).map { "e$it" } - "e5", settled().items.map { it.id })
    }

    @Test fun comingBackToTheAppListsWhatWasSavedMeanwhileKeepingThePagesScrolledTo() = runTest(UnconfinedTestDispatcher()) {
        val clock = TestTimeSource()
        val model = LibraryModel(backgroundScope, clock = clock) { request -> api.entries(request.view, request.query, request.page, tag = request.tag?.slug, site = request.site, order = request.order, length = request.length) }
        suspend fun settled() = model.state.first { !it.loading && !it.refreshing }
        settled()
        model.loadMore()
        assertEquals(31, settled().items.size)

        // A link shared from the browser while away.
        server.add(0, "shared")
        model.resumed()
        assertEquals("e1", settled().items.first().id, "not again within half a minute")
        clock += 31.seconds
        model.resumed()
        val state = model.state.first { it.items.first().id == "shared" }
        assertEquals(listOf("shared") + (1..31).map { "e$it" }, state.items.map { it.id })
        assertEquals(2, state.page)
    }

    @Test fun theNextArticleIsTheOneListedAfterSkippingArchivedOnes() = runTest(UnconfinedTestDispatcher()) {
        val model = LibraryModel(backgroundScope) { request -> api.entries(request.view, request.query, request.page, tag = request.tag?.slug, site = request.site, order = request.order, length = request.length) }
        model.state.first { !it.loading && !it.refreshing }
        assertEquals("e2", model.after("e1")?.id)
        // e2 was archived elsewhere on the list (All view): it is skipped.
        model.replace(Entry(id = "e2", url = "https://example.com/e2", title = "e2", archived = true))
        assertEquals("e3", model.after("e1")?.id)
        assertEquals(null, model.after("e30"))
        assertEquals(null, model.after("not-listed"))
    }

    @Test fun anArticleJustReadComesFirstInContinueReadingUntilFinished() = runTest(UnconfinedTestDispatcher()) {
        val model = LibraryModel(backgroundScope, reading = { listOf(Entry(id = "e9", url = "https://example.com/e9", title = "e9", readingProgress = 0.3)) }) { request -> api.entries(request.view, request.query, request.page, tag = request.tag?.slug, site = request.site, order = request.order, length = request.length) }
        model.state.first { !it.loading && !it.refreshing && it.reading.isNotEmpty() }
        model.progressed("e4", 0.4)
        assertEquals(listOf("e4", "e9"), model.state.value.reading.map { it.id })
        model.progressed("e9", 0.99)
        assertEquals(listOf("e4"), model.state.value.reading.map { it.id })
        model.remove("e4")
        assertTrue(model.state.value.reading.isEmpty())
    }

    @Test fun ordersAndFiltersByReadingTimeAndRemembersTheOrderOfEachView() = runTest(UnconfinedTestDispatcher()) {
        val asked = mutableListOf<LibraryRequest>()
        val saved = mutableMapOf(LibraryView.Archive to LibraryOrder.Oldest)
        val model = LibraryModel(backgroundScope, savedOrder = { saved[it] ?: LibraryOrder.Newest }, saveOrder = { view, order -> saved[view] = order }) { request ->
            asked += request
            EntryPage(emptyList())
        }
        model.order(LibraryOrder.Shortest)
        model.filterLength(ReadingLength.Quick)
        assertEquals(LibraryRequest(LibraryView.Unread, "", 1, null, null, LibraryOrder.Shortest, ReadingLength.Quick), asked.last())
        assertEquals(LibraryOrder.Shortest, saved[LibraryView.Unread])
        // Each view comes back in its own order.
        model.select(LibraryView.Archive)
        assertEquals(LibraryOrder.Oldest, asked.last().order)
        model.select(LibraryView.Unread)
        assertEquals(LibraryOrder.Shortest, asked.last().order)
    }

    @Test fun showsTheKeptFirstPageAtOnceAndReplacesItWhenTheInstanceAnswers() = runTest(UnconfinedTestDispatcher()) {
        var answer = kotlinx.coroutines.CompletableDeferred<EntryPage>()
        fun entry(id: String) = Entry(id = id, url = "https://example.com/$id", title = id)
        val model = LibraryModel(backgroundScope, kept = { view, _, _ -> if (view == LibraryView.Unread) EntryPage(listOf(entry("kept"))) else null }) { answer.await() }

        // The instance has not answered: the kept page shows, refreshing rather than loading.
        model.state.value.let { state ->
            assertEquals(listOf("kept"), state.items.map { it.id })
            assertTrue(state.refreshing && !state.loading && !state.hasMore)
        }
        answer.complete(EntryPage(listOf(entry("fresh")), 1, 30, 1))
        model.state.value.let { state ->
            assertEquals(listOf("fresh"), state.items.map { it.id })
            assertTrue(!state.refreshing && !state.loading)
        }

        // A view never seen, or a search, waits for the instance as before.
        answer = kotlinx.coroutines.CompletableDeferred()
        model.select(LibraryView.Starred)
        model.state.value.let { assertTrue(it.items.isEmpty() && it.loading) }
        model.select(LibraryView.Unread)
        model.search("bees")
        model.state.value.let { assertTrue(it.items.isEmpty() && it.loading) }
    }
}
