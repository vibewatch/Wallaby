package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.api.AnnotationAnchor
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.HttpTransport
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.ReadingLength
import com.vibewatch.wallaby.core.api.LibraryOrder
import com.vibewatch.wallaby.core.api.ReviewResult
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.reader.ArticleText
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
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
import com.vibewatch.wallaby.core.api.WallabyException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlinx.coroutines.sync.withLock
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class LibraryTest {
    @Test fun removingALocalQueueItemCancelsOnlyItsPendingEnqueue() = runTest {
        val server = Server()
        val kept = store()
        val library = Library(server.api, kept)
        val first = library.entry("e1")
        val second = library.entry("e2")
        server.online = false
        library.enqueue(first)
        library.enqueue(second)
        val local = library.queue().first { it.entry?.id == "e1" }
        assertEquals(listOf("e2"), library.dequeue(local).map { it.entry?.id })
        assertEquals(listOf(Change.Enqueue(entryId = "e2")), kept.changes())
        server.online = true
        assertTrue(library.sync())
        assertEquals(listOf("e2"), server.queue)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test fun removingALocalItemWaitsForInFlightSyncAndDeletesTheServerItem() = runTest {
        val server = Server()
        val kept = store()
        val library = Library(server.api, kept)
        val entry = library.entry("e1")
        server.online = false
        val local = library.enqueue(entry).single()
        server.online = true
        val requested = CompletableDeferred<Unit>()
        val answer = CompletableDeferred<Unit>()
        server.beforeAnswer = { method, path ->
            if (method == "POST" && path == "listen-queue") {
                requested.complete(Unit)
                answer.await()
            }
        }
        val syncing = async { library.sync() }
        requested.await()
        val removing = async { library.dequeue(local) }
        runCurrent()
        assertFalse(removing.isCompleted)
        answer.complete(Unit)
        assertTrue(syncing.await())
        assertTrue(removing.await().isEmpty())
        assertTrue(kept.changes().isEmpty())
        assertTrue(server.queue.isEmpty())
        assertTrue("DELETE listen-queue/qe1" in server.requests)
    }

    @Test fun removalAfterSuccessfulSyncKeepsTheServerDeletionWhenOfflineAgain() = runTest {
        val server = Server()
        val kept = store()
        val library = Library(server.api, kept)
        val entry = library.entry("e1")
        server.online = false
        val local = library.enqueue(entry).single()
        server.online = true
        assertTrue(library.sync())
        server.online = false
        assertTrue(library.dequeue(local).isEmpty())
        assertEquals(listOf(Change.Dequeue("qe1")), kept.changes())
        server.online = true
        assertTrue(library.sync())
        assertTrue(server.queue.isEmpty())
    }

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

        class Article(val id: String, var pictures: List<String> = emptyList(), var archived: Boolean = false, var starred: Boolean = false, var progress: Double = 0.0, var paragraph: Int? = null, var tags: List<String> = emptyList())

        fun entryJson(a: Article, content: Boolean) =
            """{"id":"${a.id}","url":"https://example.com/${a.id}","domain":"${if (a.id == "e1") "example.org" else "example.com"}","title":"Title ${a.id}","archived":${a.archived},"starred":${a.starred},"readingProgress":${a.progress},"listenParagraph":${a.paragraph},"tags":[${a.tags.joinToString(",") { "\"$it\"" }}]""" +
                (if (content) ""","content":"<p>Text of ${a.id}</p>${a.pictures.joinToString("") { "<img src=\\\"$it\\\">" }}"""" else "") + "}"

        fun contentOf(a: Article) = "<p>Text of ${a.id}</p>${a.pictures.joinToString("") { "<img src=\\\"$it\\\">" }}"
        fun versionOf(a: Article) = "v" + (contentOf(a) + paragraphs.getValue(a.id).joinToString("|")).hashCode().toUInt().toString(16)

        /** An entry as `ids` with `include` sends it: text, paragraphs and highlights, without the text the client [known] to have. */
        fun copyJson(a: Article, include: List<String>, known: String?): String {
            if ("content" !in include) return entryJson(a, false)
            val version = versionOf(a)
            val unchanged = known == version
            val json = entryJson(a, !unchanged).removeSuffix("}") + ""","contentVersion":"$version"""" +
                (if ("paragraphs" in include && !unchanged) ""","paragraphs":[${paragraphs.getValue(a.id).joinToString(",") { "\"$it\"" }}]""" else "") +
                (if ("annotations" in include) ""","annotations":[${notes.filter { it.entryId == a.id }.joinToString(",") { noteJson(it) }}]""" else "")
            return "$json}"
        }

        fun plan(id: String, from: Int, count: Int, total: Int = 3): String {
            val paragraphs = (from until minOf(total, from + count)).joinToString(",") { i ->
                """{"index":$i,"text":"P$i v$planVersion","chunks":[{"start":0,"end":2,"inputs":[[0,5,0]],"aligned":true,"words":[[0,2,1,1,-1]],"edges":[1,1]}]}"""
            }
            return """{"entryId":"$id","model":"paradee-8m-v1.3","voice":{"id":"af_heart","index":0},"sampleRate":24000,"paragraphCount":$total,"from":$from,"paragraphs":[$paragraphs]""" +
                (if (chinese) ""","language":"zh","download":{"model":{"url":"/api/speech-models/kokoro-zh/model.onnx","sha256":"m1","bytes":10},"voice":{"url":"/api/speech-models/kokoro-zh/voices/zf_001.bin","sha256":"v1","bytes":2}}""" else "") + "}"
        }

        /** Images the articles show, by address, served to anyone (no token). */
        val images = mutableMapOf<String, ByteArray>()
        /** One request at a time: the library sends from IO threads (real ones on iOS), and this state isn't thread-safe. */
        private val answering = kotlinx.coroutines.sync.Mutex()

        val api by lazy {
            WallabyApi(Connection("https://w.example", "t"), object : HttpTransport {
                override suspend fun send(method: String, url: String, headers: Map<String, String>, body: com.vibewatch.wallaby.core.api.HttpBody?) =
                    answering.withLock { handler.send(method, url, headers, body) }
                override suspend fun download(url: String, headers: Map<String, String>, onBytes: suspend (ByteArray, Int) -> Unit): HttpResponse = answering.withLock {
                    if (!online) throw IllegalStateException("offline")
                    requests += "IMAGE $url"
                    val bytes = images[url] ?: return@withLock HttpResponse(404, "")
                    onBytes(bytes, bytes.size)
                    HttpResponse(200, "", mapOf("Content-Type" to "image/png"))
                }
            })
        }

        /** Runs before the server answers a request (method, path): to act while a request is in flight. */
        var beforeAnswer: (suspend (String, String) -> Unit)? = null

        private val handler = HttpTransport { method, url, headers, body ->
            if (!online) throw IllegalStateException("offline")
            val path = url.removePrefix("https://w.example/api/").substringBefore("?")
            beforeAnswer?.invoke(method, path)
            val query = url.substringAfter("?", "").split("&").filter { it.isNotEmpty() }.associate { it.substringBefore("=") to it.substringAfter("=") }
            requests += "$method $path"
            val payload = body?.bytes?.decodeToString()?.let { Json.parseToJsonElement(it).jsonObject } ?: JsonObject(emptyMap())
            val parts = path.split("/")
            when {
                method == "GET" && path == "entries" && query["url"] != null -> {
                    val found = articles.values.filter { "https%3A%2F%2Fexample.com%2F${it.id}" == query["url"] }
                    HttpResponse(200, """{"items":[${found.joinToString(",") { entryJson(it, false) }}],"page":1,"perPage":1,"total":${found.size}}""")
                }
                method == "GET" && path == "entries" && query["ids"] != null -> {
                    val list = query.getValue("ids").split(",").mapNotNull { articles[it] }
                    val include = query["include"].orEmpty().split(",")
                    val known = query["known"].orEmpty().split(",").filter { ":" in it }.associate { it.substringBefore(":") to it.substringAfter(":") }
                    HttpResponse(200, """{"items":[${list.joinToString(",") { copyJson(it, include, known[it.id]) }}],"page":1,"perPage":${list.size},"total":${list.size}}""")
                }
                method == "GET" && path == "entries" -> {
                    val list = articles.values.filter {
                        when (query["view"]) { "unread" -> !it.archived; "starred" -> it.starred; "archive" -> it.archived; "reading" -> !it.archived && it.progress > 0.02 && it.progress < 0.95; else -> true } &&
                            (query["tag"] == null || it.tags.any { label -> label.lowercase() == query["tag"] }) &&
                            (query["domain"] == null || (if (it.id == "e1") "example.org" else "example.com").contains(query.getValue("domain")))
                    }.take(query["perPage"]?.toInt() ?: 30)
                    HttpResponse(200, """{"items":[${list.joinToString(",") { entryJson(it, false) }}],"page":1,"perPage":30,"total":${list.size}}""")
                }
                // Saving https://example.com/<id> makes article <id>, or finds it.
                method == "POST" && path == "entries" && payload.getValue("url").jsonPrimitive.content.endsWith("/gone") ->
                    HttpResponse(422, """{"error":{"code":"page_unavailable","message":"The page does not exist (HTTP 404). Nothing was saved."}}""")
                // A sign-in proxy in front of the instance, and one that answers with its own page.
                method == "POST" && path == "entries" && payload.getValue("url").jsonPrimitive.content.endsWith("/proxied") ->
                    HttpResponse(302, "", mapOf("Location" to "https://sso.example/login"))
                method == "POST" && path == "entries" && payload.getValue("url").jsonPrimitive.content.endsWith("/html") ->
                    HttpResponse(200, "<html><body>Sign in</body></html>")
                method == "POST" && path == "entries" && payload.getValue("url").jsonPrimitive.content.endsWith("/broken") ->
                    HttpResponse(500, """{"error":{"code":"internal_error","message":"Something went wrong."}}""")
                method == "POST" && path == "entries" && payload.getValue("url").jsonPrimitive.content.endsWith("/busy") ->
                    HttpResponse(429, """{"error":{"code":"rate_limited","message":"Too many requests"}}""")
                method == "POST" && path == "entries" -> {
                    val id = payload.getValue("url").jsonPrimitive.content.substringAfterLast("/")
                    val existing = articles[id]
                    val article = existing ?: Article(id, tags = payload["tags"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()).also { articles[id] = it }
                    HttpResponse(if (existing == null) 201 else 200, entryJson(article, false))
                }
                parts[0] == "entries" && parts.size == 2 -> {
                    val article = articles[parts[1]] ?: return@HttpTransport HttpResponse(404, """{"error":{"code":"not_found","message":"Entry not found"}}""")
                    when (method) {
                        "GET" -> HttpResponse(200, copyJson(article, listOf("content"), null))
                        "PATCH" -> {
                            payload["archived"]?.let { article.archived = it.jsonPrimitive.boolean }
                            payload["starred"]?.let { article.starred = it.jsonPrimitive.boolean }
                            // As the instance does: tags added and removed, applied to what it has.
                            payload["tags"]?.let { tags -> article.tags = tags.jsonArray.map { it.jsonPrimitive.content } }
                            val removed = payload["removeTags"]?.jsonArray?.map { it.jsonPrimitive.content.lowercase() }.orEmpty()
                            val added = payload["addTags"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()
                            article.tags = article.tags.filterNot { it.lowercase() in removed } + added.filterNot { tag -> article.tags.any { it.equals(tag, ignoreCase = true) } }
                            HttpResponse(200, entryJson(article, false))
                        }
                        "DELETE" -> { articles.remove(article.id); HttpResponse(204, "") }
                        else -> HttpResponse(405, "")
                    }
                }
                path == "review" && method == "GET" -> HttpResponse(200, """{"enabled":true,"perDay":5,"reviewed":${answers.size},"items":[${due.joinToString(",") { """{"annotation":${noteJson(it)},"entry":{"id":"${it.entryId}","title":"Title ${it.entryId}","domain":"example.com"},"paragraph":1}""" }}]}""")
                parts.size == 2 && parts[0] == "review" && method == "POST" -> {
                    val note = due.firstOrNull { it.id == parts[1] } ?: return@HttpTransport HttpResponse(404, """{"error":{"code":"not_found","message":"Annotation not found"}}""")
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
                    if (paragraphs.getValue(parts[1]).none { quote in it }) return@HttpTransport HttpResponse(422, """{"error":{"code":"quote_not_found","message":"Not in the article"}}""")
                    val note = Note("n${++noteIds}", parts[1], quote, payload["text"]?.jsonPrimitive?.content)
                    notes += note
                    HttpResponse(201, noteJson(note))
                }
                parts[0] == "annotations" && parts.size == 2 -> {
                    val note = notes.firstOrNull { it.id == parts[1] } ?: return@HttpTransport HttpResponse(404, """{"error":{"code":"not_found","message":"Not found"}}""")
                    if (method == "DELETE") { notes.remove(note); HttpResponse(204, "") } else {
                        note.text = payload.getValue("text").jsonPrimitive.content
                        HttpResponse(200, noteJson(note))
                    }
                }
                parts.size == 3 && parts[2] == "progress" -> {
                    val article = articles[parts[1]] ?: return@HttpTransport HttpResponse(404, """{"error":{"code":"not_found","message":"Entry not found"}}""")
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

    @Test fun tagsChangedOfflineKeepTagsAddedOnAnotherDevice() = runTest {
        val server = Server()
        server.articles.getValue("e1").tags = listOf("bees", "later")
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 3, withVoice = false)
        server.online = false
        // On the phone: "later" removed, "science" added; then "science" taken off again and "garden" put on.
        val first = library.update(library.entry("e1"), tags = listOf("bees", "science"))
        library.update(first, tags = listOf("bees", "garden"))
        assertEquals(listOf(Change.Update("e1", addTags = listOf("garden"), removeTags = listOf("later"))), library.store.changes())
        // Meanwhile, on the web: "reading" added.
        server.articles.getValue("e1").tags = listOf("bees", "later", "reading")
        server.online = true
        assertTrue(library.sync())
        assertEquals(listOf("bees", "reading", "garden"), server.articles.getValue("e1").tags)
    }

    @Test fun changesMadeOfflineSurviveARejectedTokenAndAreSentAfterReconnecting() = runTest {
        val server = Server()
        val kept = store()
        val library = Library(server.api, kept)
        library.prefetch("af_heart", unread = 3, withVoice = false)
        server.online = false
        library.update(library.entry("e1"), starred = true)
        assertNull(library.save("https://example.com/new1"))
        assertEquals(2, library.unsentChanges())

        // The password was reset: the token is refused and the phone disconnects, keeping the changes.
        library.clearKeepingChanges()
        assertNull(library.keptEntry("e1"))
        server.online = true
        val again = Library(server.api, kept)
        assertEquals(2, again.unsentChanges())
        assertTrue(again.sync())
        assertTrue(server.articles.getValue("e1").starred)
        assertTrue("new1" in server.articles)

        // Kept changes are only for the instance they were made on.
        server.online = false
        assertNull(again.save("https://example.com/new2"))
        again.clearKeepingChanges()
        val other = Library(WallabyApi(Connection("https://other.example", "t")) { _, _, _, _ -> HttpResponse(500, "") }, kept)
        assertEquals(0, other.unsentChanges())
        // ...and wait, parked, for the phone to connect to that one again.
        other.clearKeepingChanges()
        server.online = true
        val back = Library(server.api, kept)
        assertEquals(1, back.unsentChanges())
        assertTrue(back.sync())
        assertTrue("new2" in server.articles)
        // A full disconnect drops what was parked.
        back.clearKeepingChanges()
        kept.clear()
        assertEquals(0, Library(server.api, kept).unsentChanges())
    }

    @Test fun changesMadeForOneAccountAreNeverSentAsAnotherAccountOnTheSameInstance() = runTest {
        val kept = store()
        val offline: HttpTransport = object : HttpTransport {
            override suspend fun send(method: String, url: String, headers: Map<String, String>, body: com.vibewatch.wallaby.core.api.HttpBody?): HttpResponse = throw IllegalStateException("offline")
            override suspend fun download(url: String, headers: Map<String, String>, onBytes: suspend (ByteArray, Int) -> Unit): HttpResponse = throw IllegalStateException("offline")
        }
        fun account(id: String) = Library(WallabyApi(Connection("https://w.example", "t-$id", id), offline), kept)
        val mine = account("u1")
        assertNull(mine.save("https://example.com/mine"))
        assertEquals(1, mine.unsentChanges())
        // A connect link for another account on the same instance: its library starts with none of them.
        mine.clearKeepingChanges()
        val theirs = account("u2")
        assertEquals(0, theirs.unsentChanges())
        theirs.clearKeepingChanges()
        // Back on the first account, they are there to send.
        assertEquals(1, account("u1").unsentChanges())
    }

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

    @Test fun listeningOnlinePastTheFirstPageFetchesTheRestOfThePlanOnce() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val speech = { server.requests.count { it == "GET entries/e1/speech" } }
        val plans = library.plans("e1")
        assertEquals(listOf(0, 1, 2), plans.page("af_heart", 0).paragraphs.map { it.index })
        assertEquals(1, speech())
        // Further on: the whole plan, kept; later pages ask nothing.
        assertEquals(listOf(2), plans.page("af_heart", 2).paragraphs.map { it.index })
        assertEquals(2, speech())
        assertEquals(listOf(1, 2), plans.page("af_heart", 1).paragraphs.map { it.index })
        assertEquals(2, speech())
        assertNotNull(library.store.plan("e1", "af_heart"))

        // Too large to send at once: page by page, asking for the whole of it only once.
        server.planTooLarge = true
        val large = library.plans("e2")
        large.page("af_heart", 1)
        large.page("af_heart", 2)
        assertEquals(3, server.requests.count { it == "GET entries/e2/speech" })
        assertNull(library.store.plan("e2", "af_heart"))
    }

    @Test fun articlesChangedOrDeletedOnAnotherDeviceAreUpdatedOnThePhone() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        // On the web: e1 archived and read further, e2 deleted; on the phone, offline, e3 starred.
        server.articles.getValue("e1").apply { archived = true; progress = 0.7 }
        server.articles.remove("e2")
        server.online = false
        library.update(library.entry("e3"), starred = true)
        server.articles.getValue("e3").starred = false
        server.online = true

        library.refreshKept()
        assertTrue(library.keptEntry("e1")!!.let { it.archived && it.readingProgress == 0.7 })
        assertNull(library.keptEntry("e2"))
        // The phone's own change is still to send, so its version stays.
        assertTrue(library.keptEntry("e3")!!.starred)
        server.online = false
        val unread = library.entries(LibraryView.Unread).items.map { it.id }
        assertFalse("e1" in unread)
        assertFalse("e2" in unread)
    }

    @Test fun anArticleDeletedElsewhereLeavesThePhoneWhenOpened() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        server.articles.remove("e2")
        assertFailsWith<WallabyException> { library.entry("e2") }
        assertNull(library.keptEntry("e2"))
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

    @Test fun recoversFromUnreadableFilesWithoutLosingChangesStillToSend() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.entry("e1")
        server.online = false
        library.delete("e2")
        // The index is damaged: articles kept go, the change still to send stays.
        files.write("/offline/index".toPath()) { writeUtf8("not json") }
        val reopened = store()
        assertNull(reopened.entry("e1"))
        assertEquals(listOf<Change>(Change.Delete("e2")), reopened.changes())
        assertEquals(0, reopened.usedBytes())

        // Damaged changes are set aside, not overwritten by the next one.
        files.write("/offline/changes".toPath()) { writeUtf8("not json") }
        assertTrue(reopened.changes().isEmpty())
        assertTrue(files.exists("/offline/changes.unreadable".toPath()))
        reopened.addChange(Change.Delete("e3"))
        assertEquals(listOf<Change>(Change.Delete("e3")), reopened.changes())
    }

    @Test fun articlesOpenedStayWithinTheLimitWithOfflineSavingOff() = runTest {
        val server = Server()
        val store = store()
        val library = Library(server.api, store)
        clock += 1_000
        library.entry("e1")
        // Room for about one article: opening more (no prefetch runs to evict) drops the oldest.
        store.limitBytes = store.usedBytes()
        for (id in listOf("e2", "e3", "e4")) { clock += 1_000; library.entry(id) }
        assertTrue(store.usedBytes() <= store.limitBytes + store.limitBytes / 4, "${store.usedBytes()} > ${store.limitBytes}")
        assertNotNull(store.entry("e4"))
        assertNull(store.entry("e1"))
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
        val raw = files.list("/sealed".toPath()).joinToString("") { path -> files.read(path) { readUtf8() } }
        assertFalse(raw.contains("Text of e1"))
        assertFalse(raw.contains("Title e1"))
        assertEquals("<p>Text of e1</p>", OfflineStore(files, "/sealed".toPath(), reversing) { clock }.entry("e1")?.content)
    }

    @Test fun keepsArticlesInBatchesAndFetchesTheRestAFewAtATime() = runTest {
        val server = Server()
        (6..45).forEach { server.articles["e$it"] = Server.Article("e$it"); server.paragraphs["e$it"] = listOf("Only paragraph of e$it.") }
        val library = Library(server.api, store())
        val report = library.prefetch("af_heart", unread = 45)
        assertEquals(PrefetchReport(articles = 45, plans = 45, failed = 0), report)
        // 45 articles in three requests rather than one each.
        assertEquals(3, server.requests.count { it == "GET entries" } - 2)
        assertTrue(server.requests.none { Regex("GET entries/[^/]+$").matches(it) })
        assertEquals("<p>Text of e30</p>", library.store.entry("e30")?.content)
        assertEquals(listOf("Only paragraph of e30."), library.store.paragraphs("e30"))

        // Kept within a day: neither the articles nor unchanged plans are fetched again.
        server.requests.clear()
        assertEquals(PrefetchReport(articles = 0, plans = 0, failed = 0), library.prefetch("af_heart", unread = 45))
        // The two lists, and one look at the 45 kept articles' flags (archived elsewhere, say).
        assertEquals(3, server.requests.count { it == "GET entries" })
    }

    @Test fun listsKeptArticlesWithoutReadingTheirTextAndWritesTheIndexOncePerArticle() = runTest {
        val counting = CountingFileSystem(files)
        val store = OfflineStore(counting, "/counted".toPath(), Sealer.None) { clock }
        val server = Server()
        val library = Library(server.api, store)
        library.prefetch("af_heart", unread = 5)
        // Five articles, each with a summary, text, paragraphs, highlights and plan: the index is
        // written once for the batch of articles and once for each group fetched together.
        assertEquals(3, counting.indexWrites)

        counting.reads.clear()
        server.online = false
        assertEquals(5, library.entries(LibraryView.Unread).items.size)
        assertTrue((1..5).all { library.isOffline("e$it") })
        assertTrue(counting.reads.none { it.startsWith("html-") }, "read ${counting.reads}")

        // Reading only marks articles used in memory, writing that at most once a minute.
        counting.indexWrites = 0
        repeat(5) { clock += 1_000; library.entry("e1") }
        assertEquals(0, counting.indexWrites)
        clock += 60_000
        library.entry("e1")
        assertEquals(1, counting.indexWrites)
    }

    @Test fun keepsEachListsFirstPageWithTheChangesMadeSince() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        assertNull(library.keptPage(LibraryView.Unread))
        library.entries(LibraryView.Unread)
        library.entries(LibraryView.Starred)
        library.entries(LibraryView.Unread, query = "Title")
        assertEquals((1..5).map { "e$it" }, library.keptPage(LibraryView.Unread)?.items?.map { it.id })
        assertEquals(emptyList(), library.keptPage(LibraryView.Starred)?.items)

        // Changed here, online and offline, the kept lists follow without asking the instance.
        library.update(library.keptPage(LibraryView.Unread)!!.items[0], starred = true)
        library.delete("e2")
        server.online = false
        library.update(library.keptPage(LibraryView.Unread)!!.items.first { it.id == "e3" }, archived = true)
        assertEquals(listOf("e1", "e4", "e5"), library.keptPage(LibraryView.Unread)?.items?.map { it.id })
        // A list's kept page only holds what was in it, so starring doesn't add to Starred until it's seen again.
        assertEquals(emptyList(), library.keptPage(LibraryView.Starred)?.items)

        // Offline, the kept page lists articles whose text isn't on the phone too; only kept ones read.
        val offline = library.entries(LibraryView.Unread)
        assertTrue(offline.offline)
        assertEquals(listOf("e1", "e4", "e5"), offline.items.map { it.id })
        assertFalse(library.isOffline("e4"))
        assertNull(library.keptPage(LibraryView.Archive))

        // Only the most recently seen lists are kept.
        server.online = true
        repeat(OfflineStore.PAGES + 3) { library.entries(LibraryView.All, site = "site$it.example") }
        assertEquals(OfflineStore.PAGES, files.list("/offline".toPath()).count { it.name.startsWith("page-") })
        assertNull(library.keptPage(LibraryView.Unread))
    }

    @Test fun foldsChangesMadeOfflineAndSendsThemAFewAtATime() = runTest {
        val server = Server()
        (6..40).forEach { server.articles["e$it"] = Server.Article("e$it") }
        val counting = CountingFileSystem(files)
        val library = Library(server.api, OfflineStore(counting, "/folded".toPath(), Sealer.None) { clock })
        val shown = server.articles.keys.map { Entry(id = it, url = "https://example.com/$it", title = "Title $it") }
        server.online = false
        shown.forEach { library.update(it, archived = true) }
        library.update(shown.first { it.id == "e2" }, starred = true)
        library.progress("e2", fraction = 0.5)
        library.update(shown.first { it.id == "e2" }, archived = false)
        library.delete("e3")
        library.update(shown.first { it.id == "e3" }, starred = true)
        val changes = library.store.changes()
        // One change per article: e2's three edits fold into one, e3 is only deleted.
        assertEquals(1, changes.count { it is Change.Update && it.entryId == "e2" })
        assertEquals(Change.Update("e2", archived = false, starred = true), changes.first { it is Change.Update && it.entryId == "e2" })
        assertTrue(changes.none { it is Change.Update && it.entryId == "e3" })

        server.online = true
        server.requests.clear()
        counting.changeWrites = 0
        assertTrue(library.sync())
        assertEquals(changes.size, server.requests.size)
        assertEquals(1, counting.changeWrites)
        assertTrue(library.store.changes().isEmpty())
        assertTrue(server.articles.getValue("e2").let { it.starred && !it.archived && it.progress == 0.5 })
        assertFalse("e3" in server.articles)
        assertTrue(server.articles.values.filter { it.id != "e2" }.all { it.archived })
    }

    @Test fun keepsLinksSavedOfflineAndSendsThemWhenTheLibraryLoads() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        server.online = false
        assertNull(library.save("https://example.com/new1", listOf("bees")))
        assertNull(library.save("https://example.com/e2"))
        // Saved again with another tag before it was sent: still one save, with both tags.
        assertNull(library.save("https://example.com/new1", listOf("Bees", "later")))
        assertEquals(listOf("https://example.com/new1", "https://example.com/e2"), library.waitingLinks())
        assertEquals(listOf(Change.Save("https://example.com/new1", listOf("bees", "later")), Change.Save("https://example.com/e2")), library.store.changes())

        // Back online: loading the library sends them first, so the new article is listed.
        server.online = true
        val listed = library.entries(LibraryView.Unread).items.map { it.id }
        assertTrue("new1" in listed)
        assertEquals(listOf("bees", "later"), server.articles.getValue("new1").tags)
        assertTrue(library.waitingLinks().isEmpty())
        // Online, a save goes straight through.
        assertEquals(true, library.save("https://example.com/new2")?.created)
    }

    @Test fun tellsWhichLinksSavedOfflineTheInstanceRefusedAndRetriesOnesItCannotTakeYet() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        server.online = false
        assertNull(library.save("https://example.com/gone"))
        assertNull(library.save("https://example.com/busy"))
        server.online = true
        // The refused one is reported with the instance's reason; the rate-limited one waits.
        assertFalse(library.sync())
        assertEquals(listOf(RefusedLink("https://example.com/gone", "The page does not exist (HTTP 404). Nothing was saved.")), library.refusedLinks())
        assertEquals(listOf("https://example.com/busy"), library.waitingLinks())
        library.dismissRefusedLinks()
        assertTrue(library.refusedLinks().isEmpty())
    }

    @Test fun aHighlightChangedWhileItIsBeingSentEndsUpAsTheReaderLeftIt() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val texts = library.paragraphs("e3")
        server.online = false
        val edited = library.highlight("e3", selection(texts, 0, "First paragraph"))
        val deleted = library.highlight("e3", selection(texts, 1, "Second"))
        server.online = true
        // While each is being sent, the reader adds a note to the first and deletes the second.
        server.beforeAnswer = { method, path ->
            if (method == "POST" && path == "entries/e3/annotations") {
                if (server.notes.isEmpty()) library.store.addChange(Change.EditAnnotation(edited.id, "e3", "tides"))
                else library.store.addChange(Change.DeleteAnnotation(deleted.id, "e3"))
            }
        }
        assertTrue(library.sync())
        server.beforeAnswer = null
        assertTrue(library.sync())
        assertTrue(library.store.changes().isEmpty(), library.store.changes().toString())
        // One highlight, with its note; the deleted one is gone from the server too.
        assertEquals(listOf("First paragraph" to "tides"), server.notes.map { it.quote to it.text })
    }

    @Test fun keepsChangesThatSomethingInFrontOfTheInstanceAnswered() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        server.online = false
        assertNull(library.save("https://example.com/proxied"))
        server.online = true
        // A redirect is no refusal from the instance: the link stays, and shows once it keeps failing.
        repeat(3) { assertFalse(library.sync()) }
        assertEquals(listOf("https://example.com/proxied"), library.waitingLinks())
        assertTrue(library.refusedLinks().isEmpty())
        assertEquals("saved link", library.stuckChange()?.kind)

        // A page instead of JSON is retried too, not thrown at the reader.
        library.discardStuckChange()
        server.online = false
        assertNull(library.save("https://example.com/html"))
        server.online = true
        assertFalse(library.sync())
        assertEquals(listOf("https://example.com/html"), library.waitingLinks())
    }

    @Test fun keepsChangesMadeWhileASyncIsSending() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        server.online = false
        assertNull(library.save("https://example.com/busy"))
        library.delete("e1")
        server.online = true
        // While the sync waits on the first change, the reader stars an article; the sync then
        // fails on the busy link and saves its queue.
        var once = true
        server.beforeAnswer = { method, path ->
            if (once && method == "POST" && path == "entries") {
                once = false
                library.store.addChange(Change.Update("e2", starred = true))
            }
        }
        assertFalse(library.sync())
        val left = library.store.changes()
        assertTrue(Change.Update("e2", starred = true) in left, left.toString())
        assertTrue(left.any { it is Change.Save })
        assertTrue(left.any { it is Change.Delete })

        // Once the link goes through, the deletion and the star follow, and nothing is left.
        server.beforeAnswer = null
        library.store.updateChanges { list -> list.map { if (it is Change.Save) Change.Save("https://example.com/e9") else it } }
        assertTrue(library.sync())
        assertTrue(library.store.changes().isEmpty())
        assertTrue(server.articles.getValue("e2").starred)
        assertFalse("e1" in server.articles)
    }

    @Test fun showsAChangeTheInstanceKeepsFailingOnAndLetsTheReaderDropIt() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        server.online = false
        assertNull(library.save("https://example.com/broken"))
        library.delete("e1")
        assertEquals("Waiting: 1 saved link, 1 deletion", library.syncReport().first())
        server.online = true

        // Unreachable doesn't count; a failing server does, three times in a row.
        assertFalse(library.sync())
        assertNull(library.stuckChange())
        assertFalse(library.sync())
        assertFalse(library.sync())
        val stuck = assertNotNull(library.stuckChange())
        assertEquals("saved link", stuck.kind)
        assertEquals("Something went wrong.", stuck.reason)
        assertNotNull(stuck.requestId)
        assertTrue(library.syncReport().any { it.startsWith("Last failure: saved link, HTTP 500, 3 in a row") }, library.syncReport().toString())
        assertTrue("e1" in server.articles)

        // Dropping it lets the changes behind it through.
        library.discardStuckChange()
        assertNull(library.stuckChange())
        assertTrue(library.sync())
        assertFalse("e1" in server.articles)
        assertEquals(listOf("Nothing waiting to be sent"), library.syncReport())
    }

    @Test fun continueReadingListsStartedArticlesAndIsKeptForOffline() = runTest {
        val server = Server()
        server.articles.getValue("e2").progress = 0.4
        server.articles.getValue("e3").progress = 0.99
        val library = Library(server.api, store())
        assertEquals(listOf("e2"), library.continueReading().map { it.id })

        // Offline: the kept list, with progress made on this phone; finished ones leave it.
        library.entry("e2")
        server.online = false
        library.progress("e2", fraction = 0.6)
        assertEquals(listOf(0.6), library.continueReading().map { it.readingProgress })
        library.progress("e2", fraction = 0.98)
        assertTrue(library.continueReading().isEmpty())
    }

    @Test fun ordersAndFiltersKeptArticlesOfflineAsOnline() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val minutes = mapOf("e1" to 3, "e2" to 12, "e3" to 30)
        library.entries(LibraryView.Unread).items.forEach { library.store.putEntry(it.copy(readingTime = minutes[it.id] ?: 1, createdAt = "2026-12-0${it.id.last()}")) }
        server.online = false
        assertEquals(listOf("e3", "e2"), library.entries(LibraryView.Unread, order = LibraryOrder.Longest).items.filter { it.id in minutes }.take(2).map { it.id })
        assertEquals(listOf("e2"), library.entries(LibraryView.Unread, length = ReadingLength.Medium).items.map { it.id })
        assertEquals("e1", library.entries(LibraryView.Unread, order = LibraryOrder.Oldest).items.first().id)
    }

    @Test fun archivesStarsAndTagsSeveralArticlesAtOnceOnlineOrOffline() = runTest {
        val server = Server()
        (6..12).forEach { server.articles["e$it"] = Server.Article("e$it") }
        val library = Library(server.api, store())
        val shown = library.entries(LibraryView.Unread).items
        val picked = shown.filter { it.id in setOf("e1", "e2", "e6", "e7", "e8") }
        val archived = library.updateAll(picked, archived = true)
        assertTrue(archived.all { it.archived })
        assertTrue(picked.all { server.articles.getValue(it.id).archived })
        assertEquals(picked.size, server.requests.count { it.startsWith("PATCH") })

        val tagged = library.tagAll(picked.take(2), listOf("later"))
        assertEquals(listOf(listOf("later"), listOf("later")), tagged.map { it.tags })

        // Offline: each is kept to send, and one sync sends them all.
        server.online = false
        library.updateAll(picked, starred = true)
        assertEquals(picked.size, library.store.changes().size)
        server.online = true
        assertTrue(library.sync())
        assertTrue(picked.all { server.articles.getValue(it.id).starred })

        val queue = library.enqueueAll(shown.filter { it.id in setOf("e3", "e4") })
        assertEquals(listOf("e3", "e4"), queue.mapNotNull { it.entry?.id }.takeLast(2))
        library.deleteAll(listOf("e9", "e10"))
        assertFalse("e9" in server.articles || "e10" in server.articles)
    }

    @Test fun keepsWhatCouldNotBeSentWhenTheConnectionDropsHalfway() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        val shown = library.entries(LibraryView.Unread).items
        server.online = false
        shown.forEach { library.update(it, starred = true) }
        server.online = true
        var answered = 0
        val flaky = Library(WallabyApi(Connection("https://w.example", "t")) { method, url, headers, body ->
            if (++answered > 2) throw IllegalStateException("offline")
            HttpResponse(200, server.entryJson(server.articles.getValue(url.substringAfterLast("/")).also { it.starred = true }, false))
        }, library.store)
        assertFalse(flaky.sync())
        // Four went at once and two came back: those two are done, the rest wait.
        assertEquals(3, library.store.changes().size)
        assertEquals(2, server.articles.values.count { it.starred })
        assertTrue(library.sync())
        assertTrue(server.articles.values.all { it.starred })
    }

    @Test fun keepsImagesWithArticlesAndShowsThemOffline() = runTest {
        val server = Server()
        server.articles.getValue("e1").pictures = listOf("/media/one", "https://img.example/two.png", "https://img.example/missing.png", "https://img.example/big.png")
        server.images["https://w.example/media/one"] = byteArrayOf(1, 2, 3)
        server.images["https://img.example/two.png"] = byteArrayOf(4)
        server.images["https://img.example/big.png"] = ByteArray(1_500_001)
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 2, withVoice = false, images = false)
        assertTrue(server.requests.none { it.startsWith("IMAGE") }, "not asked for on a costly network")

        clock += 24L * 60 * 60 * 1000
        library.prefetch("af_heart", unread = 2, withVoice = false)
        assertEquals(4, server.requests.count { it.startsWith("IMAGE") })
        server.online = false
        val offline = library.entry("e1").content!!
        assertTrue("""<img src="data:image/png;base64,AQID">""" in offline, offline)
        assertTrue("""<img src="data:image/png;base64,BA==">""" in offline)
        assertTrue("""<img src="https://img.example/missing.png">""" in offline)
        assertTrue("""<img src="https://img.example/big.png">""" in offline)
        // The kept copy shown before the instance answers has the addresses, as the instance's has.
        assertTrue("/media/one" in library.keptEntry("e1")!!.content!!)

        val before = library.store.usedBytes()
        library.store.removeEntry("e1")
        assertTrue(library.store.usedBytes() < before)
        assertTrue(files.list("/offline".toPath()).none { it.name.startsWith("images-") })
    }

    @Test fun keepsArticlesInOneRequestAndDownloadsTextAgainOnlyWhenItChanged() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        assertEquals(2, library.prefetch("af_heart", unread = 2, withVoice = false).articles)
        // Text, paragraphs and highlights come with the articles: nothing is asked per article.
        assertTrue(server.requests.none { it.endsWith("/paragraphs") || it.endsWith("/annotations") }, server.requests.toString())
        assertEquals(listOf("First paragraph of e1.", "Second paragraph of e1."), library.store.paragraphs("e1"))

        // A day later: e2's text changed and e1 got a highlight on another device.
        clock += 24L * 60 * 60 * 1000
        server.paragraphs["e2"] = listOf("Rewritten.")
        server.notes += Server.Note("n9", "e1", "First paragraph", "from the web")
        server.requests.clear()
        assertEquals(1, library.prefetch("af_heart", unread = 2, withVoice = false).articles)
        assertTrue(server.requests.none { it.endsWith("/paragraphs") || it.endsWith("/annotations") }, server.requests.toString())
        assertEquals(listOf("Rewritten."), library.store.paragraphs("e2"))
        assertEquals(listOf("First paragraph of e1.", "Second paragraph of e1."), library.store.paragraphs("e1"))
        assertEquals("<p>Text of e1</p>", library.keptEntry("e1")!!.content)
        assertEquals(listOf("from the web"), library.store.annotations("e1")!!.map { it.text })
    }

    @Test fun paragraphsKeptFromOlderTextAreFetchedAgainWithTheNextSave() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 2, withVoice = false)
        // The article changed on the instance and was opened online: its new text is kept, and
        // the paragraphs made from the old text no longer stand for it.
        server.paragraphs["e2"] = listOf("Rewritten.")
        library.entry("e2")
        assertEquals(null, library.store.paragraphs("e2"))
        clock += 24L * 60 * 60 * 1000
        library.prefetch("af_heart", unread = 2, withVoice = false)
        assertEquals(listOf("Rewritten."), library.store.paragraphs("e2"))
    }

    @Test fun searchesTheTextAndHighlightsOfKeptArticlesOffline() = runTest {
        val server = Server()
        server.paragraphs["e2"] = listOf("Bees dance to show where flowers are.", "The waggle points at the sun.")
        server.paragraphs["e3"] = listOf("Nothing about insects here.")
        server.articles.getValue("e4").tags = listOf("waggle")
        server.notes += Server.Note("n1", "e3", "Nothing about insects", "waggle dance notes")
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        server.online = false

        // Every word must match; the tag beats the highlight, which beats the body.
        val found = library.entries(LibraryView.Unread, query = "Waggle")
        assertTrue(found.offline)
        assertEquals(listOf("e4", "e3", "e2"), found.items.map { it.id })
        assertEquals(listOf("e2"), library.entries(LibraryView.Unread, query = "waggle  SUN").items.map { it.id })
        assertEquals(emptyList(), library.entries(LibraryView.Unread, query = "waggle moon").items)
        // A search looks through every view, archived articles too, as online.
        library.update(library.entry("e2"), archived = true)
        assertEquals(listOf("e2"), library.entries(LibraryView.Unread, query = "flowers").items.map { it.id })

        val searchable = library.searchableArticles().first { it.id == "e3" }
        assertEquals("Nothing about insects here.", searchable.text)
        assertEquals(listOf("Nothing about insects — waggle dance notes"), searchable.highlights)
        assertEquals("example.com", searchable.site)
    }

    @Test fun highlightsTheSentenceBeingReadOnceOnlineOrOffline() = runTest {
        val server = Server()
        server.paragraphs["e2"] = listOf("Bees dance.", "They point at the sun. Then they waggle.")
        val library = Library(server.api, store())
        library.prefetch("af_heart", unread = 5, withVoice = false)
        fun reading(sentence: IntRange?, status: com.vibewatch.wallaby.core.speech.NarrationStatus = com.vibewatch.wallaby.core.speech.NarrationStatus.Playing) =
            com.vibewatch.wallaby.core.listen.ListenState(
                track = com.vibewatch.wallaby.core.listen.Track.Article("e2", "Title e2"),
                narration = com.vibewatch.wallaby.core.speech.NarrationState(status = status, paragraph = 1, paragraphCount = 2, text = "They point at the sun. Then they waggle.", sentence = sentence),
            )

        val first = library.highlightListening(reading(23..39))!!
        assertEquals("Then they waggle.", first.quote)
        assertEquals("Then they waggle.", server.notes.single().quote)
        // Pressed twice for the same sentence: still one highlight.
        assertEquals(first.id, library.highlightListening(reading(23..39))?.id)
        assertEquals(1, server.notes.size)

        // Offline: kept and sent later, with its context from the kept paragraphs.
        server.online = false
        val offline = library.highlightListening(reading(0..21, com.vibewatch.wallaby.core.speech.NarrationStatus.Paused))!!
        assertTrue(offline.id.startsWith("local-"))
        val sent = library.store.changes().single() as Change.AddAnnotation
        assertEquals("Bees dance.\n", sent.prefix)
        server.online = true
        library.sync()
        assertEquals(listOf("Then they waggle.", "They point at the sun."), server.notes.map { it.quote })

        // Nothing being read, or an overview: nothing to highlight.
        assertNull(library.highlightListening(reading(null)))
        assertNull(library.highlightListening(reading(0..5, com.vibewatch.wallaby.core.speech.NarrationStatus.Idle)))
        assertNull(library.highlightListening(com.vibewatch.wallaby.core.listen.ListenState()))
    }

    @Test fun offersACopiedLinkOnceAndOnlyWhenItIsNotSaved() = runTest {
        val server = Server()
        val library = Library(server.api, store())
        assertNull(library.copiedLinkToOffer("no link here"))
        assertNull(library.copiedLinkToOffer(null))
        assertNull(library.copiedLinkToOffer("Read https://example.com/e1 later"), "already saved")
        assertEquals("https://new.example/story", library.copiedLinkToOffer("Look: https://new.example/story."))
        assertNull(library.copiedLinkToOffer("https://new.example/story"), "offered once")
        // Offline it can't be saved, so it isn't offered, and is offered when back.
        server.online = false
        assertNull(library.copiedLinkToOffer("https://other.example/a"))
        server.online = true
        assertEquals("https://other.example/a", library.copiedLinkToOffer("https://other.example/a"))
    }

    private class CountingFileSystem(delegate: okio.FileSystem) : okio.ForwardingFileSystem(delegate) {
        val reads = mutableListOf<String>()
        var indexWrites = 0
        var changeWrites = 0
        override fun source(file: okio.Path): okio.Source = super.source(file).also { reads += file.name }
        override fun atomicMove(source: okio.Path, target: okio.Path) {
            if (target.name == "index") indexWrites++
            if (target.name == "changes") changeWrites++
            super.atomicMove(source, target)
        }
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
        // The instance tells tags apart by slug: "News" is its "news", which keeps its label.
        assertEquals(listOf("news", "Science", "travel"), server.articles.getValue("e3").tags)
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
