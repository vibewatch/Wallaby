package com.vibewatch.wallaby.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlin.test.Test

class WallabyApiTest {
    private data class Request(val method: String, val url: String, val headers: Map<String, String>, val body: String?)

    private val entryJson = """{"id":"e1","url":"https://example.com/a","title":"A story","summary":"Short","domain":"example.com",
        "readingTime":6,"previewImage":null,"archived":false,"starred":true,"tags":["essays"],"readingProgress":0.4,
        "extractionFailed":false,"createdAt":"2026-01-03T09:00:00.000Z"}"""

    private fun api(status: Int, body: String, requests: MutableList<Request> = mutableListOf()) =
        WallabyApi(Connection("https://wallaby.example.com", "wby_token")) { method, url, headers, payload ->
            requests += Request(method, url, headers, payload)
            HttpResponse(status, body)
        }

    @Test fun `lists a view with the bearer token and parses the page`() = runTest {
        val requests = mutableListOf<Request>()
        val page = api(200, """{"items":[$entryJson],"page":1,"perPage":30,"total":31}""", requests).entries(LibraryView.Unread)
        assertEquals("https://wallaby.example.com/api/entries?view=unread&page=1&perPage=30", requests.single().url)
        assertEquals("Bearer wby_token", requests.single().headers["Authorization"])
        assertEquals(listOf("essays"), page.items.single().tags)
        assertTrue(page.items.single().starred)
        assertTrue(page.hasMore)
    }

    @Test fun `searches the whole library`() = runTest {
        val requests = mutableListOf<Request>()
        api(200, """{"items":[],"page":1,"perPage":30,"total":0}""", requests).entries(LibraryView.Starred, query = "slow web")
        assertEquals("https://wallaby.example.com/api/entries?view=all&page=1&perPage=30&q=slow%20web", requests.single().url)
    }

    @Test fun `reads where an archived copy came from`() = runTest {
        assertEquals(null, api(200, entryJson).entry("e1").snapshot)
        val archived = entryJson.replace("}", ""","snapshot":{"url":"https://web.archive.org/web/20240302101500id_/https://example.com/a","capturedAt":"2024-03-02T10:15:00.000Z"}}""")
        assertEquals(Snapshot("https://web.archive.org/web/20240302101500id_/https://example.com/a", "2024-03-02T10:15:00.000Z"), api(200, archived).entry("e1").snapshot)
    }

    @Test fun `tells a new save from a known link`() = runTest {
        val requests = mutableListOf<Request>()
        assertTrue(api(201, entryJson, requests).save("https://example.com/a", listOf("later")).created)
        assertEquals(Json.parseToJsonElement("""{"url":"https://example.com/a","tags":["later"]}"""), Json.parseToJsonElement(requests.single().body!!))
        assertEquals("application/json", requests.single().headers["Content-Type"])
        assertFalse(api(200, entryJson).save("https://example.com/a").created)
    }

    @Test fun `sends only the fields being changed`() = runTest {
        val requests = mutableListOf<Request>()
        api(200, entryJson, requests).update("e1", archived = true)
        assertEquals("PATCH", requests.single().method)
        assertEquals("""{"archived":true}""", requests.single().body)
    }

    @Test fun `turns API errors into readable messages`() = runTest {
        suspend fun message(status: Int, body: String): String = try { api(status, body).verify(); fail("expected a failure"); "" } catch (error: WallabyException) { error.message!! }
        assertTrue(message(401, """{"error":{"code":"access_denied","message":"Authentication required"}}""").contains("token was rejected"))
        assertEquals("url must be an HTTP or HTTPS address", message(400, """{"error":{"code":"invalid_url","message":"url must be an HTTP or HTTPS address"}}"""))
        assertTrue(message(404, "<html>Not here</html>").contains("does not expose the Wallaby API"))
        assertTrue(message(502, "Bad gateway").contains("HTTP 502"))
    }

    @Test fun `tells the app only when the token itself is rejected`() = runTest {
        var rejections = 0
        for (status in listOf(401, 403, 500)) {
            val client = api(status, """{"error":{"code":"x","message":"no"}}""").apply { onRejected = { rejections += 1 } }
            runCatching { client.verify() }
        }
        assertEquals(1, rejections)
    }

    @Test fun `reports an unreachable instance plainly`() = runTest {
        val offline = WallabyApi(Connection("https://wallaby.example.com", "t")) { _, _, _, _ -> throw IllegalStateException("Unable to resolve host wallaby.example.com") }
        try { offline.verify(); fail("expected a failure") } catch (error: WallabyException) { assertTrue(error.message!!.contains("Could not reach")) }
    }

    @Test fun `asks for a page of the speech plan`() = runTest {
        val requests = mutableListOf<Request>()
        val page = api(200, """{"model":"paradee-8m-v1.3","voice":{"id":"bm_fable","index":3},"sampleRate":24000,"paragraphCount":1,"from":0,"paragraphs":[]}""", requests)
            .speech("e 1", "bm_fable", from = 4)
        assertEquals("https://wallaby.example.com/api/entries/e%201/speech?voice=bm_fable&from=4&count=4", requests.single().url)
        assertEquals("bm_fable", page.voice.id)
    }

    @Test fun `keeps the error code of a refused speech plan`() = runTest {
        try {
            api(402, """{"error":{"code":"plan_required","message":"Natural voice come with Wallaby Plus."}}""").speech("e1", "af_heart", 0)
            fail("Expected a failure")
        } catch (error: WallabyException) {
            assertEquals("plan_required", error.code)
            assertEquals(402, error.status)
        }
    }
}
