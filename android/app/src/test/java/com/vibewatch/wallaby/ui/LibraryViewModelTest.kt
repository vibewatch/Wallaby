package com.vibewatch.wallaby.ui

import com.vibewatch.wallaby.data.Connection
import com.vibewatch.wallaby.data.HttpResponse
import com.vibewatch.wallaby.data.WallabyApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import java.net.URI

@OptIn(ExperimentalCoroutinesApi::class)
class LibraryViewModelTest {
    // The server's unread list, which the test changes as the reader archives.
    private val server = (1..31).map { "e$it" }.toMutableList()

    private val api = WallabyApi(Connection("https://wallaby.example.com", "wby_token")) { _, url, _, _ ->
        val query = URI(url).query.split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
        val page = query.getValue("page").toInt()
        val perPage = query.getValue("perPage").toInt()
        val items = JSONArray()
        server.drop((page - 1) * perPage).take(perPage).forEach { id ->
            items.put(JSONObject().put("id", id).put("url", "https://example.com/$id").put("title", id).put("tags", JSONArray()))
        }
        HttpResponse(200, JSONObject().put("items", items).put("page", page).put("perPage", perPage).put("total", server.size).toString())
    }

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun LibraryViewModel.settled() = runBlocking { withTimeout(5_000) { state.first { !it.loading && !it.refreshing } } }

    @Test fun `archiving an entry does not make the next page skip one`() {
        val model = LibraryViewModel(api)
        assertEquals(30, model.settled().items.size)

        // Archived in the reader: gone from the server's unread list and from the screen.
        server.remove("e5")
        model.remove("e5")
        model.loadMore()

        // e31 moved up onto the first page on the server; it must still be listed.
        assertEquals((1..31).map { "e$it" } - "e5", model.settled().items.map { it.id })
    }
}
