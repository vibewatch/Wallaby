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

    private fun api(status: Int, body: String, requests: MutableList<Request> = mutableListOf(), responseHeaders: Map<String, String> = emptyMap()) =
        WallabyApi(Connection("https://wallaby.example.com", "wby_token")) { method, url, headers, payload ->
            requests += Request(method, url, headers, payload?.bytes?.decodeToString())
            HttpResponse(status, body, headers = responseHeaders)
        }

    @Test fun listsAViewWithTheBearerTokenAndParsesThePage() = runTest {
        val requests = mutableListOf<Request>()
        val page = api(200, """{"items":[$entryJson],"page":1,"perPage":30,"total":31}""", requests).entries(LibraryView.Unread)
        assertEquals("https://wallaby.example.com/api/entries?view=unread&page=1&perPage=30", requests.single().url)
        assertEquals("Bearer wby_token", requests.single().headers["Authorization"])
        assertEquals(listOf("essays"), page.items.single().tags)
        assertTrue(page.items.single().starred)
        assertTrue(page.hasMore)
    }

    @Test fun searchesTheWholeLibrary() = runTest {
        val requests = mutableListOf<Request>()
        api(200, """{"items":[],"page":1,"perPage":30,"total":0}""", requests).entries(LibraryView.Starred, query = "slow web")
        assertEquals("https://wallaby.example.com/api/entries?view=all&page=1&perPage=30&q=slow%20web", requests.single().url)
    }

    @Test fun readsWhereAnArchivedCopyCameFrom() = runTest {
        assertEquals(null, api(200, entryJson).entry("e1").snapshot)
        val archived = entryJson.replace("}", ""","snapshot":{"url":"https://web.archive.org/web/20240302101500id_/https://example.com/a","capturedAt":"2024-03-02T10:15:00.000Z"}}""")
        assertEquals(Snapshot("https://web.archive.org/web/20240302101500id_/https://example.com/a", "2024-03-02T10:15:00.000Z"), api(200, archived).entry("e1").snapshot)
    }

    @Test fun tellsANewSaveFromAKnownLink() = runTest {
        val requests = mutableListOf<Request>()
        assertTrue(api(201, entryJson, requests).save("https://example.com/a", listOf("later")).created)
        assertEquals(Json.parseToJsonElement("""{"url":"https://example.com/a","tags":["later"]}"""), Json.parseToJsonElement(requests.single().body!!))
        assertEquals("application/json", requests.single().headers["Content-Type"])
        assertFalse(api(200, entryJson).save("https://example.com/a").created)
    }

    @Test fun sendsOnlyTheFieldsBeingChanged() = runTest {
        val requests = mutableListOf<Request>()
        api(200, entryJson, requests).update("e1", archived = true)
        assertEquals("PATCH", requests.single().method)
        assertEquals("""{"archived":true}""", requests.single().body)
    }

    @Test fun verifyingLearnsWhichAccountTheTokenIsFor() = runTest {
        val requests = mutableListOf<Request>()
        val account = api(200, """{"id":"u1","username":"reader"}""", requests).verify()
        assertEquals(Account("u1", "reader"), account)
        assertEquals("https://wallaby.example.com/api/me", requests.single().url)
        assertEquals("https://wallaby.example.com#u1", Connection("https://wallaby.example.com", "t", account.id).owner)
        assertEquals("https://wallaby.example.com", Connection("https://wallaby.example.com", "t").owner)
    }

    @Test fun turnsAPIErrorsIntoReadableMessages() = runTest {
        suspend fun message(status: Int, body: String): String = try { api(status, body).verify(); fail("expected a failure"); "" } catch (error: WallabyException) { error.message!! }
        assertTrue(message(401, """{"error":{"code":"access_denied","message":"Authentication required"}}""").contains("token was rejected"))
        assertEquals("url must be an HTTP or HTTPS address", message(400, """{"error":{"code":"invalid_url","message":"url must be an HTTP or HTTPS address"}}"""))
        assertTrue(message(404, "<html>Not here</html>").contains("does not expose the Wallaby API"))
        assertTrue(message(502, "Bad gateway").contains("HTTP 502"))
    }

    @Test fun tellsTheAppOnlyWhenTheTokenItselfIsRejected() = runTest {
        var rejections = 0
        for (status in listOf(401, 403, 500)) {
            val client = api(status, """{"error":{"code":"x","message":"no"}}""").apply { onRejected = { rejections += 1 } }
            runCatching { client.verify() }
        }
        assertEquals(1, rejections)
    }

    @Test fun reportsAnUnreachableInstancePlainly() = runTest {
        val offline = WallabyApi(Connection("https://wallaby.example.com", "t")) { _, _, _, _ -> throw IllegalStateException("Unable to resolve host wallaby.example.com") }
        try { offline.verify(); fail("expected a failure") } catch (error: WallabyException) { assertTrue(error.message!!.contains("Could not reach")) }
    }

    @Test fun asksForAPageOfTheSpeechPlan() = runTest {
        val requests = mutableListOf<Request>()
        val page = api(200, """{"model":"paradee-8m-v1.3","voice":{"id":"bm_fable","index":3},"sampleRate":24000,"paragraphCount":1,"from":0,"paragraphs":[]}""", requests)
            .speech("e 1", "bm_fable", from = 4)
        assertEquals("https://wallaby.example.com/api/entries/e%201/speech?voice=bm_fable&from=4&count=4", requests.single().url)
        assertEquals("bm_fable", page.voice.id)
    }

    @Test fun keepsTheErrorCodeOfARefusedSpeechPlan() = runTest {
        try {
            api(402, """{"error":{"code":"plan_required","message":"Natural voice come with Wallaby Plus."}}""").speech("e1", "af_heart", 0)
            fail("Expected a failure")
        } catch (error: WallabyException) {
            assertEquals("plan_required", error.code)
            assertEquals(402, error.status)
        }
    }

    @Test fun asksForTheWholePlanOnlyWhenItChanged() = runTest {
        val requests = mutableListOf<Request>()
        val plan = """{"model":"paradee-8m-v1.3","voice":{"id":"af_heart","index":0},"sampleRate":24000,"paragraphCount":0,"from":0,"paragraphs":[]}"""
        val fresh = api(200, plan, requests, mapOf("etag" to "\"v1\"")).speechAll("e1", "af_heart")
        assertEquals("\"v1\"", (fresh as Fetched.Fresh).etag)
        assertEquals("https://wallaby.example.com/api/entries/e1/speech?voice=af_heart&all=1", requests.last().url)
        assertEquals(Fetched.NotModified, api(304, "", requests).speechAll("e1", "af_heart", "\"v1\""))
        assertEquals("\"v1\"", requests.last().headers["If-None-Match"])
    }

    @Test fun managesTheListenQueue() = runTest {
        val requests = mutableListOf<Request>()
        val item = """{"id":"q1","position":1024,"addedAt":"2026-12-14T08:00:00.000Z","entry":$entryJson,"artifact":null}"""
        val added = api(201, item, requests).enqueue(entryId = "e1", next = true)
        assertEquals("e1", added.entry?.id)
        assertEquals(Json.parseToJsonElement("""{"entryId":"e1","at":"next"}"""), Json.parseToJsonElement(requests.last().body!!))
        val moved = api(200, """{"items":[$item]}""", requests).moveQueueItem("q1", 0)
        assertEquals("PATCH", requests.last().method)
        assertEquals("""{"index":0}""", requests.last().body)
        assertEquals(listOf("q1"), moved.map { it.id })
        val (count, queue) = api(200, """{"added":1,"items":[$item]}""", requests).enqueueUnread(limit = 500)
        assertEquals(1, count)
        assertEquals(1, queue.size)
        assertEquals("""{"view":"unread","limit":100}""", requests.last().body)
    }

    @Test fun streamsAnAnswerAndReturnsTheCitedSources() = runTest {
        val requests = mutableListOf<Request>()
        val stream = listOf(
            """{"type":"delta","text":"Tides "}""",
            """{"type":"delta","text":"follow the Moon [1]."}""",
            """{"type":"done","threadId":"t1","message":{"id":"m1","role":"assistant","content":"Tides follow the Moon [1].","sources":[{"n":1,"entryId":"e1","title":"Tides","paragraph":3}],"createdAt":"2026-12-14T08:00:00.000Z"}}""",
        ).joinToString("\n")
        val pieces = mutableListOf<String>()
        val (thread, message) = api(200, stream, requests).ask(AskTarget.Library(tag = "science"), "Why tides?") { pieces += it }
        assertEquals(listOf("Tides ", "follow the Moon [1]."), pieces)
        assertEquals("t1", thread)
        assertEquals(CitedSource(1, "e1", "Tides", 3), message.sources.single())
        assertEquals(Json.parseToJsonElement("""{"library":{"tag":"science"},"question":"Why tides?"}"""), Json.parseToJsonElement(requests.last().body!!))
        assertEquals("application/x-ndjson", requests.last().headers["Accept"])

        val failed = runCatching { api(200, """{"type":"error","message":"The provider is busy."}""").ask(AskTarget.Article("e1"), "Hi") }
        assertEquals("The provider is busy.", failed.exceptionOrNull()?.message)
    }

    @Test fun followsASiteAndExplainsWhenThereIsNoFeed() = runTest {
        val requests = mutableListOf<Request>()
        val feed = """{"id":"f1","url":"https://example.com/feed.xml","siteUrl":"https://example.com/","title":"Example","tags":["blogs"],"error":null,"failures":0}"""
        val subscribed = api(201, feed, requests).subscribe("https://example.com/post", listOf("blogs"))
        assertTrue(subscribed.created)
        assertEquals("Example", subscribed.feed.displayTitle)
        assertEquals(Json.parseToJsonElement("""{"url":"https://example.com/post","tags":["blogs"]}"""), Json.parseToJsonElement(requests.last().body!!))
        assertFalse(api(200, feed).subscribe("https://example.com/").created)

        val missing = runCatching { api(422, """{"error":{"code":"feed_not_found","message":"No feed"}}""").subscribe("https://example.com/") }
        assertEquals("feed_not_found", (missing.exceptionOrNull() as WallabyException).code)

        val listed = api(200, """{"items":[{"id":"f2","url":"https://b.example/rss","title":"","error":"HTTP 500","failures":3}]}""", requests).feeds()
        assertEquals("https://b.example/rss", listed.single().displayTitle)
        assertEquals("HTTP 500", listed.single().error)
        api(204, "", requests).unsubscribe("f2")
        assertEquals("DELETE https://wallaby.example.com/api/feeds/f2", requests.last().let { "${it.method} ${it.url}" })
    }

    @Test fun uploadsAPDFAsAMultipartForm() = runTest {
        val requests = mutableListOf<Request>()
        val result = api(201, entryJson, requests).upload("paper \"1\".pdf", "%PDF-1.7".encodeToByteArray(), listOf("course"))
        assertTrue(result.created)
        val type = requests.last().headers["Content-Type"]!!
        assertTrue(type.startsWith("multipart/form-data; boundary="))
        val boundary = type.substringAfter("boundary=")
        val body = requests.last().body!!
        assertTrue(body.contains("name=\"tags\"\r\n\r\ncourse\r\n"))
        assertTrue(body.contains("filename=\"paper _1_.pdf\"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7\r\n--$boundary--"))
    }

    @Test fun highlightsAQuoteWithALittleContext() = runTest {
        val requests = mutableListOf<Request>()
        val annotation = api(201, """{"id":"a1","entryId":"e1","quote":"rise","anchors":[{"paragraph":0,"start":6,"end":10}]}""", requests)
            .highlight("e1", "rise", prefix = "x".repeat(40) + "Tides ", suffix = " and fall")
        assertEquals(AnnotationAnchor(0, 6, 10), annotation.anchors.single())
        val sent = Json.parseToJsonElement(requests.last().body!!).toString()
        assertTrue(sent.contains("\"prefix\":\"" + "x".repeat(26) + "Tides \""))
    }

    @Test fun addsAPassageFromABookLeavingOutWhatWasNotGiven() = runTest {
        val requests = mutableListOf<Request>()
        val added = api(201, """{"book":{"id":"b1","title":"The Sea Around Us","author":""},"annotation":{"id":"a1","entryId":"b1","quote":"The sea"}}""", requests)
            .addPassage(" The Sea Around Us ", " ", "The sea", note = "", page = 12)
        assertEquals("b1", added.annotation.entryId)
        assertEquals("POST", requests.last().method)
        assertTrue(requests.last().url.endsWith("/api/books/passages"))
        assertEquals("""{"title":"The Sea Around Us","passage":"The sea","page":12}""", requests.last().body)
    }
}
