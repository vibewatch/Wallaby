package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.api.AnnotationAnchor
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.ReviewResult
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.reader.ArticleText
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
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
        val paragraphs = articles.keys.associateWith { listOf("First paragraph of $it.", "Second paragraph of $it.") }.toMutableMap()
        class Note(val id: String, val entryId: String, val quote: String, var text: String?)
        val notes = mutableListOf<Note>()
        var noteIds = 0
        /** Highlights due for review, and the answers the instance got. */
        val due = mutableListOf<Note>()
        val answers = mutableListOf<Pair<String, String>>()

        fun noteJson(n: Note): String {
            val paragraph = paragraphs.getValue(n.entryId).indexOfFirst { n.quote in it }
            val start = paragraphs.getValue(n.entryId).getOrNull(paragraph)?.indexOf(n.quote) ?: -1
            val anchors = if (paragraph >= 0) """[{"paragraph":$paragraph,"start":$start,"end":${start + n.quote.length}}]""" else "[]"
            return """{"id":"${n.id}","entryId":"${n.entryId}","quote":"${n.quote}","text":${n.text?.let { "\"$it\"" }},"anchors":$anchors}"""
        }

        class Article(val id: String, var archived: Boolean = false, var starred: Boolean = false, var progress: Double = 0.0, var paragraph: Int? = null, var tags: List<String> = emptyList())

        fun entryJson(a: Article, content: Boolean) =
            """{"id":"${a.id}","url":"https://example.com/${a.id}","domain":"${if (a.id == "e1") "example.org" else "example.com"}","title":"Title ${a.id}","archived":${a.archived},"starred":${a.starred},"readingProgress":${a.progress},"listenParagraph":${a.paragraph},"tags":[${a.tags.joinToString(",") { "\"$it\"" }}]""" +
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
                        when (query["view"]) { "unread" -> !it.archived; "starred" -> it.starred; "archive" -> it.archived; else -> true } &&
                            (query["tag"] == null || it.tags.any { label -> label.lowercase() == query["tag"] }) &&
                            (query["domain"] == null || (if (it.id == "e1") "example.org" else "example.com").contains(query.getValue("domain")))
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
                            payload["tags"]?.let { tags -> article.tags = tags.jsonArray.map { it.jsonPrimitive.content } }
                            HttpResponse(200, entryJson(article, false))
                        }
                        "DELETE" -> { articles.remove(article.id); HttpResponse(204, "") }
                        else -> HttpResponse(405, "")
                    }
                }
                path == "review" && method == "GET" -> HttpResponse(200, """{"enabled":true,"perDay":5,"reviewed":${answers.size},"items":[${due.joinToString(",") { """{"annotation":${noteJson(it)},"entry":{"id":"${it.entryId}","title":"Title ${it.entryId}","domain":"example.com"},"paragraph":1}""" }}]}""")
                parts.size == 2 && parts[0] == "review" && method == "POST" -> {
                    val note = due.firstOrNull { it.id == parts[1] } ?: return@WallabyApi HttpResponse(404, """{"error":{"code":"not_found","message":"Annotation not found"}}""")
                    due.remove(note)
                    answers += note.id to payload.getValue("result").jsonPrimitive.content
                    HttpResponse(200, """{"id":"${note.id}","reviewInterval":3,"reviewDueAt":"2026-12-17T08:00:00.000Z"}""")
                }
                path == "tags" -> {
                    val counts = articles.values.flatMap { it.tags }.groupingBy { it.lowercase() }.eachCount()
                    HttpResponse(200, "[" + counts.entries.joinToString(",") { (slug, count) -> """{"id":"t-$slug","label":"$slug","slug":"$slug","entryCount":$count}""" } + "]")
                }
                parts.size == 3 && parts[2] == "paragraphs" ->
                    HttpResponse(200, """{"paragraphs":[${paragraphs.getValue(parts[1]).joinToString(",") { "\"$it\"" }}]}""")
                parts.size == 3 && parts[2] == "annotations" && method == "GET" ->
                    HttpResponse(200, "[" + notes.filter { it.entryId == parts[1] }.joinToString(",") { noteJson(it) } + "]")
                parts.size == 3 && parts[2] == "annotations" && method == "POST" -> {
                    val quote = payload.getValue("quote").jsonPrimitive.content
                    if (paragraphs.getValue(parts[1]).none { quote in it }) return@WallabyApi HttpResponse(422, """{"error":{"code":"quote_not_found","message":"Not in the article"}}""")
                    val note = Note("n${++noteIds}", parts[1], quote, payload["text"]?.jsonPrimitive?.content)
                    notes += note
                    HttpResponse(201, noteJson(note))
                }
                parts[0] == "annotations" && parts.size == 2 -> {
                    val note = notes.firstOrNull { it.id == parts[1] } ?: return@WallabyApi HttpResponse(404, """{"error":{"code":"not_found","message":"Not found"}}""")
                    if (method == "DELETE") { notes.remove(note); HttpResponse(204, "") } else {
                        note.text = payload.getValue("text").jsonPrimitive.content
                        HttpResponse(200, noteJson(note))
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

    private fun selection(paragraphs: List<String>, paragraph: Int, words: String) =
        ArticleText.selection(paragraphs, paragraph, paragraphs[paragraph].indexOf(words).let { it until it + words.length })!!

    @Test fun highlightsOfflineAndSendsThemLater() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 2, withVoice = false)
        server.notes += Server.Note("n0", "e1", "Second", "Kept from the web")
        server.online = false

        // Kept with the article: its text, and the highlights it had (none yet when it was fetched).
        val texts = library.paragraphs("e1")
        assertEquals(listOf("First paragraph of e1.", "Second paragraph of e1."), texts)
        val first = library.highlight("e1", selection(texts, 0, "First paragraph"))
        assertTrue(first.id.startsWith("local-"))
        assertEquals(listOf(AnnotationAnchor(0, 0, 15)), first.anchors)
        val noted = library.editNote(first, "A note")
        val second = library.highlight("e1", selection(texts, 1, "paragraph of"))
        val gone = library.highlight("e1", selection(texts, 1, "Second"))
        library.deleteAnnotation(gone)
        assertEquals(listOf("A note", null), library.annotations("e1").map { it.text })
        // Made and removed offline: nothing to send. The note went into the highlight.
        assertEquals(2, library.store.changes().size)
        assertEquals("A note", noted.text)

        server.online = true
        assertTrue(library.sync())
        assertEquals(listOf("Kept from the web", "A note", null), server.notes.map { it.text })
        val fresh = library.annotations("e1")
        assertEquals(server.notes.map { it.id }, fresh.map { it.id })

        // Edits to a highlight made offline, after it was sent, go to the instance's copy.
        library.editNote(first, "Changed")
        assertEquals("Changed", server.notes[1].text)
        library.deleteAnnotation(second)
        assertEquals(2, server.notes.size)
    }

    @Test fun editsAndRemovesHighlightsMadeOfflineInOrderOnceSent() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val texts = library.paragraphs("e2")
        server.online = false
        val made = library.highlight("e2", selection(texts, 0, "First"))
        server.online = true
        // Sent before the edit, which then reaches the highlight by its new id.
        val noted = library.editNote(made, "Later")
        assertEquals("Later", server.notes.single().text)
        library.deleteAnnotation(noted)
        assertEquals(emptyList(), server.notes.map { it.id })
        assertEquals(emptyList(), library.store.changes())
    }

    @Test fun tellsTheReaderAboutHighlightsTheInstanceRefused() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val texts = library.paragraphs("e3")
        server.online = false
        library.highlight("e3", selection(texts, 0, "First paragraph"))
        library.highlight("e3", selection(texts, 1, "Second"))
        // The article was refetched meanwhile and its first paragraph changed.
        server.paragraphs["e3"] = listOf("A new opening.", "Second paragraph of e3.")
        server.online = true

        assertTrue(library.sync())
        assertEquals(listOf("Second"), server.notes.map { it.quote })
        assertEquals(listOf("First paragraph"), library.unsyncedHighlights("e3"))
        assertEquals(listOf("Second"), library.annotations("e3").map { it.quote })
        library.dismissUnsyncedHighlights("e3")
        assertEquals(emptyList(), library.unsyncedHighlights("e3"))
    }

    @Test fun keepsChangesInOrderAcrossRestarts() = runTest {
        val server = Server()
        val texts = Library(server.api, store()).paragraphs("e4")
        server.online = false
        Library(server.api, store()).highlight("e4", selection(texts, 0, "First"))
        server.online = true
        val again = Library(server.api, store())
        assertEquals(listOf("First"), again.annotations("e4").map { it.quote })
        assertEquals(listOf("First"), server.notes.map { it.quote })
    }

    @Test fun filtersByTagAndRetagsOffline() = runTest {
        val server = Server()
        server.articles.getValue("e1").tags = listOf("science")
        server.articles.getValue("e2").tags = listOf("science", "news")
        server.articles.getValue("e3").tags = listOf("news")
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        val tags = library.tags()
        assertEquals(listOf("news", "science"), tags.map { it.label }.sorted())
        val science = tags.first { it.label == "science" }
        assertEquals(listOf("e1", "e2"), library.entries(LibraryView.Unread, tag = science).items.map { it.id })

        server.online = false
        // Offline: the tags last seen, and the kept articles filtered by label.
        assertEquals(tags.map { it.label }.toSet(), library.tags().map { it.label }.toSet())
        assertEquals(setOf("e1", "e2"), library.entries(LibraryView.Unread, tag = science).items.map { it.id }.toSet())
        val retagged = library.setTags(library.entry("e3"), listOf("News", "Science", " travel "))
        assertEquals(listOf("News", "Science", "travel"), retagged.tags)
        assertEquals(setOf("e1", "e2", "e3"), library.entries(LibraryView.Unread, tag = science).items.map { it.id }.toSet())
        // A new label can be picked again before the instance has seen it.
        assertTrue(library.tags().any { it.label == "travel" })

        server.online = true
        assertTrue(library.sync())
        assertEquals(listOf("News", "Science", "travel"), server.articles.getValue("e3").tags)
    }

    @Test fun answersTheDaysReviewOfflineAndSendsTheAnswersLater() = runTest {
        val server = Server()
        server.due += listOf(Server.Note("n1", "e1", "Second paragraph of e1.", null), Server.Note("n2", "e2", "Second paragraph of e2.", "Worth it"))
        server.due += Server.Note("gone", "e3", "Second paragraph of e3.", null)
        val library = Library(server.api, store())
        val review = library.review()
        assertEquals(listOf("n1", "n2", "gone"), review.items.map { it.annotation.id })
        assertEquals(1, review.items[1].paragraph)
        assertEquals("Worth it", review.items[1].annotation.note)

        server.online = false
        library.answerReview(review.items[0], ReviewResult.Remembered)
        // Deleted on the web meanwhile: the instance will refuse it, and the rest still go through.
        server.due.removeAll { it.id == "gone" }
        library.answerReview(review.items[2], ReviewResult.Again)
        val offline = library.review()
        assertEquals(listOf("n2"), offline.items.map { it.annotation.id }, "answered highlights leave the list at once")
        assertEquals(2, offline.reviewed)

        server.online = true
        assertEquals(listOf("n2"), library.review().items.map { it.annotation.id })
        assertEquals(listOf("n1" to "remembered"), server.answers)
        library.answerReview(library.review().items.single(), ReviewResult.Again)
        assertEquals(listOf("n1" to "remembered", "n2" to "again"), server.answers)
        assertTrue(library.review().items.isEmpty())
        assertTrue(library.sync())
    }

    @Test fun keepsTheArticleTextWhenAChangeComesBackWithoutIt() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val starred = library.update(library.entry("e5"), starred = true)
        assertEquals("<p>Text of e5</p>", starred.content)
    }

    @Test fun showsTheArticlesFromOneSiteOnlineAndOffline() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        assertEquals(listOf("e1"), library.entries(LibraryView.Unread, site = "example.org").items.map { it.id })
        server.online = false
        assertEquals(listOf("e1"), library.entries(LibraryView.Unread, site = "example.org").items.map { it.id })
        assertEquals(4, library.entries(LibraryView.Unread, site = "example.com").items.size)
    }
}
