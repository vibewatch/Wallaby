package com.vibewatch.wallaby.core.library

import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.WallabyApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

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
        val model = LibraryModel(backgroundScope) { view, query, page, tag, site -> api.entries(view, query, page, tag = tag?.slug, site = site) }
        suspend fun settled() = model.state.first { !it.loading && !it.refreshing }
        assertEquals(30, settled().items.size)

        // Archived in the reader: gone from the server's unread list and from the screen.
        server.remove("e5")
        model.remove("e5")
        model.loadMore()

        // e31 moved up onto the first page on the server; it must still be listed.
        assertEquals((1..31).map { "e$it" } - "e5", settled().items.map { it.id })
    }
}
