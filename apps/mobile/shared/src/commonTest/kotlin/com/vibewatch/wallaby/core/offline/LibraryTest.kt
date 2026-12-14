package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.WallabyApi
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okio.Path.Companion.toPath
import okio.fakefilesystem.FakeFileSystem
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LibraryTest {
    /** A small Wallaby instance in memory that can go offline. */
    private class Server {
        var online = true
        val articles = (1..5).associate { "e$it" to Article("e$it") }.toMutableMap()
        val queue = mutableListOf<String>()
        val requests = mutableListOf<String>()
        var planVersion = 1
        var planTooLarge = false
        var chinese = false

        class Article(val id: String, var archived: Boolean = false, var starred: Boolean = false, var progress: Double = 0.0, var paragraph: Int? = null)

        fun entryJson(a: Article, content: Boolean) =
            """{"id":"${a.id}","url":"https://example.com/${a.id}","title":"Title ${a.id}","archived":${a.archived},"starred":${a.starred},"readingProgress":${a.progress},"listenParagraph":${a.paragraph}""" +
                (if (content) ""","content":"<p>Text of ${a.id}</p>"""" else "") + "}"

        fun plan(id: String, from: Int, count: Int, total: Int = 3): String {
            val paragraphs = (from until minOf(total, from + count)).joinToString(",") { i ->
                """{"index":$i,"text":"P$i v$planVersion","chunks":[{"start":0,"end":2,"inputs":[[0,5,0]],"aligned":true,"words":[[0,2,1,1,-1]],"edges":[1,1]}]}"""
            }
            return """{"entryId":"$id","model":"paradee-8m-v1.3","voice":{"id":"af_heart","index":0},"sampleRate":24000,"paragraphCount":$total,"from":$from,"paragraphs":[$paragraphs]""" +
                (if (chinese) ""","language":"zh","download":{"model":{"url":"/api/speech-models/kokoro-zh/model.onnx","sha256":"m1","bytes":10},"voice":{"url":"/api/speech-models/kokoro-zh/voices/zf_001.bin","sha256":"v1","bytes":2}}""" else "") + "}"
        }

        val api = WallabyApi(Connection("https://w.example", "t")) { method, url, headers, body ->
            if (!online) throw IllegalStateException("offline")
            val path = url.removePrefix("https://w.example/api/").substringBefore("?")
            val query = url.substringAfter("?", "").split("&").filter { it.isNotEmpty() }.associate { it.substringBefore("=") to it.substringAfter("=") }
            requests += "$method $path"
            val payload = body?.bytes?.decodeToString()?.let { Json.parseToJsonElement(it).jsonObject } ?: JsonObject(emptyMap())
            val parts = path.split("/")
            when {
                method == "GET" && path == "entries" -> {
                    val list = articles.values.filter {
                        when (query["view"]) { "unread" -> !it.archived; "starred" -> it.starred; "archive" -> it.archived; else -> true }
                    }.take(query["perPage"]?.toInt() ?: 30)
                    HttpResponse(200, """{"items":[${list.joinToString(",") { entryJson(it, false) }}],"page":1,"perPage":30,"total":${list.size}}""")
                }
                parts[0] == "entries" && parts.size == 2 -> {
                    val article = articles[parts[1]] ?: return@WallabyApi HttpResponse(404, """{"error":{"code":"not_found","message":"Entry not found"}}""")
                    when (method) {
                        "GET" -> HttpResponse(200, entryJson(article, true))
                        "PATCH" -> {
                            payload["archived"]?.let { article.archived = it.jsonPrimitive.boolean }
                            payload["starred"]?.let { article.starred = it.jsonPrimitive.boolean }
                            HttpResponse(200, entryJson(article, false))
                        }
                        "DELETE" -> { articles.remove(article.id); HttpResponse(204, "") }
                        else -> HttpResponse(405, "")
                    }
                }
                parts.size == 3 && parts[2] == "progress" -> {
                    val article = articles[parts[1]] ?: return@WallabyApi HttpResponse(404, """{"error":{"code":"not_found","message":"Entry not found"}}""")
                    payload["progress"]?.let { article.progress = maxOf(article.progress, it.jsonPrimitive.double) }
                    payload["paragraph"]?.let { article.paragraph = it.jsonPrimitive.int }
                    HttpResponse(200, "{}")
                }
                parts.size == 3 && parts[2] == "speech" -> when {
                    query["all"] == "1" && planTooLarge -> HttpResponse(413, """{"error":{"code":"plan_too_large","message":"Too large"}}""")
                    query["all"] == "1" -> {
                        val etag = "\"${parts[1]}-v$planVersion\""
                        if (headers["If-None-Match"] == etag) HttpResponse(304, "") else HttpResponse(200, plan(parts[1], 0, 100), mapOf("ETag" to etag))
                    }
                    else -> HttpResponse(200, plan(parts[1], query.getValue("from").toInt(), query.getValue("count").toInt()))
                }
                path == "listen-queue" && method == "GET" -> HttpResponse(200, """{"items":[${queue.mapIndexed { i, id -> """{"id":"q$id","position":$i,"entry":${entryJson(articles.getValue(id), false)}}""" }.joinToString(",")}]}""")
                path == "listen-queue" && method == "POST" -> {
                    val id = payload.getValue("entryId").jsonPrimitive.content
                    if (id !in queue) queue += id
                    HttpResponse(201, """{"id":"q$id","position":0,"entry":${entryJson(articles.getValue(id), false)}}""")
                }
                parts[0] == "listen-queue" && method == "DELETE" -> { queue.remove(parts[1].removePrefix("q")); HttpResponse(204, "") }
                else -> HttpResponse(404, """{"error":{"code":"not_found","message":"No route $method $path"}}""")
            }
        }
    }

    private var clock = 1_000L
    private val files = FakeFileSystem()
    private fun store(limit: Long = OfflineStore.DEFAULT_LIMIT) = OfflineStore(files, "/offline".toPath(), Sealer.None, limit) { clock }

    @Test fun readsAndListensToKeptArticlesWithoutAConnection() = runTest {
        val server = Server()
        server.queue += "e2"
        val library = Library(server.api, store())
        val report = library.prefetch("af_heart", unread = 3)
        assertEquals(PrefetchReport(articles = 3, plans = 3, failed = 0), report)

        server.online = false
        assertEquals("<p>Text of e2</p>", library.entry("e2").content)
        val page = library.entries(LibraryView.Unread)
        assertTrue(page.offline)
        assertEquals(setOf("e1", "e2", "e3"), page.items.map { it.id }.toSet())
        // The voice reads from the kept plan, from any paragraph.
        val plan = library.plans("e2").page("af_heart", 1)
        assertEquals(listOf(1, 2), plan.paragraphs.map { it.index })
        assertEquals(listOf("e2"), library.queue().map { it.entry?.id })
        val missing = assertFailsWith<com.vibewatch.wallaby.core.api.WallabyException> { library.entry("e5") }
        assertEquals("offline", missing.code)
    }

    @Test fun replaysChangesMadeOfflineInOrder() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        server.online = false

        val starred = library.update(library.entry("e1"), starred = true)
        assertTrue(starred.starred)
        library.update(library.entry("e1"), archived = true)
        library.progress("e2", fraction = 0.3, paragraph = 4)
        library.progress("e2", fraction = 0.2, paragraph = 2)
        library.enqueue(library.entry("e3"))
        library.update(library.entry("e4"), archived = true)
        assertEquals(4, library.store.changes().size)
        assertTrue(library.entry("e1").archived)

        // e4 was deleted on another device meanwhile: its change is dropped, the rest go through.
        server.online = true
        server.articles.remove("e4")
        assertTrue(library.sync())
        assertTrue(server.articles.getValue("e1").starred && server.articles.getValue("e1").archived)
        assertEquals(0.3, server.articles.getValue("e2").progress)
        assertEquals(2, server.articles.getValue("e2").paragraph)
        assertEquals(listOf("e3"), server.queue)
        assertEquals(emptyList(), library.store.changes())
    }

    @Test fun keepsChangesWhenTheInstanceIsStillUnreachable() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val first = library.entry("e1")
        server.online = false
        library.update(first, starred = true)
        assertFalse(library.sync())
        assertEquals(1, library.store.changes().size)
        server.online = true
        // The next change goes out after the earlier one.
        library.update(library.entry("e2"), archived = true)
        assertTrue(server.articles.getValue("e1").starred)
        assertTrue(server.articles.getValue("e2").archived)
    }

    @Test fun fetchesADownloadedVoiceOnceForAllTheArticlesThatNeedIt() = runTest {
        val server = Server().apply { chinese = true }
        val library = Library(server.api, store())
        val prepared = mutableListOf<String>()
        val report = library.prefetch("af_heart,zf_001", unread = 5, prepareVoice = { prepared += it.voice.url })
        assertEquals(listOf("/api/speech-models/kokoro-zh/voices/zf_001.bin"), prepared)
        assertEquals(0, report.failed)

        val failing = Library(server.api, OfflineStore(files, "/other".toPath(), Sealer.None) { clock })
        assertEquals(1, failing.prefetch("af_heart,zf_001", unread = 5, prepareVoice = { error("disk full") }).failed)
    }

    @Test fun downloadsAPlanOnlyWhenItChangedAndPagesLargeOnes() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 1)
        assertEquals(PrefetchReport(0, 0, 0), library.prefetch("af_heart", unread = 1))
        server.planVersion = 2
        assertEquals(1, library.prefetch("af_heart", unread = 1).plans)
        assertEquals("P0 v2", library.store.plan("e1", "af_heart")?.page?.paragraphs?.first()?.text)

        server.planTooLarge = true
        server.planVersion = 3
        val paged = Library(server.api, OfflineStore(files, "/other".toPath(), Sealer.None) { clock })
        paged.prefetch("af_heart", unread = 1)
        assertEquals(3, paged.store.plan("e1", "af_heart")?.page?.paragraphs?.size)
    }

    @Test fun dropsTheLeastRecentlyUsedArticlesFirstAndForgetsEverythingOnDisconnect() = runTest {
        val server = Server()
        val store = store()
        val library = Library(server.api, store)
        for (id in listOf("e1", "e2", "e3")) { clock += 1_000; library.entry(id) }
        clock += 1_000
        store.entry("e1") // read again: now the most recent
        val each = store.usedBytes() / 3
        store.limitBytes = each * 2
        store.evict()
        assertNull(store.entry("e2"))
        assertNotNull(store.entry("e1"))
        assertNotNull(store.entry("e3"))
        assertTrue(store.usedBytes() <= store.limitBytes)

        store.limitBytes = each
        store.evict(keep = setOf("e3"))
        assertNotNull(store.entry("e3"))
        assertNull(store.entry("e1"))

        library.clear()
        assertEquals(0, store.usedBytes())
        assertNull(store.entry("e3"))
    }

    @Test fun sealsWhatItWrites() = runTest {
        val reversing = object : Sealer {
            override fun seal(bytes: ByteArray) = bytes.reversedArray()
            override fun open(bytes: ByteArray) = bytes.reversedArray()
        }
        val store = OfflineStore(files, "/sealed".toPath(), reversing) { clock }
        val library = Library(Server().api, store)
        library.entry("e1")
        val raw = files.list("/sealed".toPath()).first { it.name.startsWith("entry-") }.let { path -> files.read(path) { readUtf8() } }
        assertFalse(raw.contains("Text of e1"))
        assertEquals("<p>Text of e1</p>", OfflineStore(files, "/sealed".toPath(), reversing) { clock }.entry("e1")?.content)
    }
}
