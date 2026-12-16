package com.vibewatch.wallaby.core.api

import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpRequestRetry
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.timeout
import io.ktor.client.request.prepareRequest
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.encodeURLParameter
import io.ktor.utils.io.readAvailable
import io.ktor.utils.io.readUTF8Line
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlin.random.Random

/**
 * The instance and token the app talks to, and [account], the id of the account the token belongs
 * to (from `GET /api/me`). Changes kept on the phone belong to the instance and account together.
 */
data class Connection(val baseUrl: String, val token: String, val account: String? = null) {
    /** Whose the changes kept on the phone are: this instance's account. */
    val owner: String get() = account?.let { "$baseUrl#$it" } ?: baseUrl
}

/** The account a token belongs to. */
@kotlinx.serialization.Serializable
data class Account(val id: String, val username: String)

/** A request body and its media type. */
class HttpBody(val bytes: ByteArray, val contentType: String) {
    companion object {
        fun json(text: String) = HttpBody(text.encodeToByteArray(), "application/json")
    }
}

class HttpResponse(val status: Int, val body: String, val headers: Map<String, String> = emptyMap()) {
    fun header(name: String): String? = headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
}

/** Sends requests; swapped for a fake in tests. */
fun interface HttpTransport {
    @Throws(Exception::class)
    suspend fun send(method: String, url: String, headers: Map<String, String>, body: HttpBody?): HttpResponse

    /**
     * Sends a request whose answer arrives a line at a time (newline-delimited JSON). A transport
     * that cannot stream hands over the lines once the whole answer is in.
     */
    @Throws(Exception::class)
    suspend fun stream(method: String, url: String, headers: Map<String, String>, body: HttpBody?, onLine: suspend (String) -> Unit): HttpResponse {
        val response = send(method, url, headers, body)
        if (response.status in 200..299) response.body.lineSequence().filter { it.isNotBlank() }.forEach { onLine(it) }
        return response
    }

    /**
     * Fetches a large binary file a chunk at a time, handing each to [onBytes] (the first `count`
     * bytes of the array). The response's body is only read for an error.
     */
    @Throws(Exception::class)
    suspend fun download(url: String, headers: Map<String, String>, onBytes: suspend (ByteArray, Int) -> Unit): HttpResponse =
        throw UnsupportedOperationException("This connection cannot download files.")
}

/** A failure with a message written for the reader. [status] is 0 when the instance could not be reached. */
class WallabyException(
    message: String,
    val status: Int = 0,
    val code: String? = null,
    cause: Throwable? = null,
    /** The id the request carried in `X-Request-Id`, to find it in the server's log. */
    val requestId: String? = null,
) : Exception(message, cause) {
    /** The phone is offline or the instance is down: worth retrying later, unlike a refusal. */
    val unreachable: Boolean get() = status == 0
}

internal val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true; encodeDefaults = false }

/** The Wallaby JSON API (docs/reference/api.md), authenticated with a personal API token. */
class WallabyApi(private val connection: Connection, private val transport: HttpTransport = KtorTransport()) {
    val baseUrl: String get() = connection.baseUrl
    /** Whose the changes kept on the phone are ([Connection.owner]). */
    val owner: String get() = connection.owner

    /** Called when the instance rejects the token: it was revoked or the password was reset. */
    var onRejected: (() -> Unit)? = null

    /** Confirms the address is a Wallaby instance and the token is accepted; returns whose it is. */
    @Throws(Exception::class)
    suspend fun verify(): Account = get("me")

    // Library

    @Throws(Exception::class)
    suspend fun entries(view: LibraryView, query: String = "", page: Int = 1, perPage: Int = 30, tag: String? = null, site: String? = null, order: LibraryOrder = LibraryOrder.Newest, length: ReadingLength? = null): EntryPage {
        val search = (if (query.isBlank()) "" else "&q=${encode(query.trim())}") + (tag?.let { "&tag=${encode(it)}" } ?: "") + (site?.let { "&domain=${encode(it)}" } ?: "") +
            // Newest first is the default; a search is then ranked by relevance.
            (if (order != LibraryOrder.Newest) "&sort=${order.apiName}" else "") +
            (length?.minRead?.let { "&minRead=$it" } ?: "") + (length?.maxRead?.let { "&maxRead=$it" } ?: "")
        // A search looks through the whole library, as the web app's search box does.
        val scope = if (query.isBlank()) view.apiName else "all"
        return get("entries?view=$scope&page=$page&perPage=$perPage$search")
    }

    /** Unread articles started and not finished, the most recently read first (`view=reading`). */
    @Throws(Exception::class)
    suspend fun continueReading(limit: Int = 5): List<Entry> = get<EntryPage>("entries?view=reading&perPage=$limit").items

    /** The saved article at [url], or null when it isn't in the library. */
    @Throws(Exception::class)
    suspend fun savedEntry(url: String): Entry? = get<EntryPage>("entries?url=${encode(url)}").items.firstOrNull()

    /** Several articles without their text, in one request (at most 100); unknown or deleted ids are left out. */
    @Throws(Exception::class)
    suspend fun summariesById(ids: List<String>): List<Entry> =
        if (ids.isEmpty()) emptyList() else get<EntryPage>("entries?ids=${ids.joinToString(",") { encode(it) }}").items

    /**
     * Several articles to keep offline, in one request (at most 100): each with its text as [entry]
     * gives it, its paragraphs and its highlights. [known] maps ids to the [Entry.contentVersion] the
     * phone keeps; those whose text is unchanged come without it (and without paragraphs).
     * Unknown ids are left out.
     */
    @Throws(Exception::class)
    suspend fun offlineCopies(ids: List<String>, known: Map<String, String> = emptyMap()): List<OfflineCopy> {
        if (ids.isEmpty()) return emptyList()
        val have = known.entries.joinToString(",") { (id, version) -> "${encode(id)}:${encode(version)}" }
        val body = send("GET", "entries?ids=${ids.joinToString(",") { encode(it) }}&include=content,paragraphs,annotations&highlights=1" +
            (if (have.isEmpty()) "" else "&known=$have"), null).body
        val extras = decode<OfflineExtrasPage>(body).items.associateBy { it.id }
        return decode<EntryPage>(body).items.map { entry ->
            val more = extras[entry.id]
            OfflineCopy(entry, more?.paragraphs, more?.annotations.orEmpty())
        }
    }

    /** An article with its text; the instance marks its paragraphs and the reader's highlights in it. */
    @Throws(Exception::class)
    suspend fun entry(id: String): Entry = get("entries/${encode(id)}?include=content&highlights=1")

    /** The article's readable paragraphs as plain text: the split the voice, highlights, and translations use. */
    @Throws(Exception::class)
    suspend fun paragraphs(id: String): List<String> = get<ParagraphList>("entries/${encode(id)}/paragraphs").paragraphs

    /** Saves a link; [SaveResult.created] is false when it was already in the library. */
    @Throws(Exception::class)
    suspend fun save(url: String, tags: List<String> = emptyList()): SaveResult {
        val response = send("POST", "entries", jsonBody(SaveRequest.serializer(), SaveRequest(url, tags.ifEmpty { null })))
        return SaveResult(decode(Entry.serializer(), response.body), created = response.status == 201)
    }

    /** Uploads a PDF; the instance extracts its text into a readable article. */
    @Throws(Exception::class)
    suspend fun upload(fileName: String, bytes: ByteArray, tags: List<String> = emptyList()): SaveResult {
        val response = send("POST", "entries", multipart(fileName, bytes, "application/pdf", tags))
        return SaveResult(decode(Entry.serializer(), response.body), created = response.status == 201)
    }

    @Throws(Exception::class)
    suspend fun update(id: String, archived: Boolean? = null, starred: Boolean? = null, addTags: List<String> = emptyList(), removeTags: List<String> = emptyList()): Entry {
        val body = jsonBody(EntryChanges.serializer(), EntryChanges(archived, starred, addTags.ifEmpty { null }, removeTags.ifEmpty { null }))
        return decode(Entry.serializer(), send("PATCH", "entries/${encode(id)}", body).body)
    }

    @Throws(Exception::class)
    suspend fun delete(id: String) {
        send("DELETE", "entries/${encode(id)}", null)
    }

    /**
     * Records how far the article has been read, as a fraction, and the paragraph last listened to.
     * The server only moves reading progress forward; the listening position may go back.
     */
    @Throws(Exception::class)
    suspend fun progress(id: String, fraction: Double? = null, paragraph: Int? = null) {
        send("POST", "entries/${encode(id)}/progress", jsonBody(ProgressReport.serializer(), ProgressReport(fraction?.coerceIn(0.0, 1.0), paragraph)))
    }

    // Natural voice

    /**
     * How to speak paragraphs [from] to [from] + [count] of an entry with the natural voice: the
     * model's inputs and each word's tokens. The audio is made on the phone.
     */
    @Throws(Exception::class)
    suspend fun speech(id: String, voice: String, from: Int, count: Int = 4): SpeechPlanPage =
        get("entries/${encode(id)}/speech?voice=${encode(voice)}&from=$from&count=$count")

    /** The whole article's speech plan, for listening offline; unchanged plans are not sent again. */
    @Throws(Exception::class)
    suspend fun speechAll(id: String, voice: String, etag: String? = null): Fetched<SpeechPlanPage> =
        conditional("entries/${encode(id)}/speech?voice=${encode(voice)}&all=1", etag)

    /** An audio overview's script planned for its two voices. */
    @Throws(Exception::class)
    suspend fun overviewSpeech(artifactId: String, etag: String? = null): Fetched<OverviewSpeech> =
        conditional("ai/artifacts/${encode(artifactId)}/speech", etag)

    // Listen queue

    @Throws(Exception::class)
    suspend fun queue(): List<QueueItem> = get<QueueList>("listen-queue").items

    /** Adds an article or audio overview to the queue, at the end or to play next. Already queued items are not repeated. */
    @Throws(Exception::class)
    suspend fun enqueue(entryId: String? = null, artifactId: String? = null, next: Boolean = false): QueueItem {
        require((entryId == null) != (artifactId == null)) { "Queue an article or an audio overview" }
        val body = jsonBody(QueueAdd.serializer(), QueueAdd(entryId, artifactId, if (next) "next" else "end"))
        return decode(QueueItem.serializer(), send("POST", "listen-queue", body).body)
    }

    /** Queues unread articles (optionally with a tag); returns how many were added and the queue after. */
    @Throws(Exception::class)
    suspend fun enqueueUnread(tag: String? = null, limit: Int = 20): Pair<Int, List<QueueItem>> {
        val body = jsonBody(QueueBulk.serializer(), QueueBulk("unread", tag, limit.coerceIn(1, 100)))
        val result = decode(QueueBulkResult.serializer(), send("POST", "listen-queue/bulk", body).body)
        return result.added to result.items
    }

    @Throws(Exception::class)
    suspend fun moveQueueItem(id: String, index: Int): List<QueueItem> =
        decode(QueueList.serializer(), send("PATCH", "listen-queue/${encode(id)}", jsonBody(QueueMove.serializer(), QueueMove(index))).body).items

    @Throws(Exception::class)
    suspend fun dequeue(id: String) {
        send("DELETE", "listen-queue/${encode(id)}", null)
    }

    @Throws(Exception::class)
    suspend fun clearQueue() {
        send("DELETE", "listen-queue", null)
    }

    // Settings and briefing

    @Throws(Exception::class)
    suspend fun preferences(): Preferences = get("preferences")

    @Throws(Exception::class)
    suspend fun updatePreferences(changes: PreferenceChanges): Preferences =
        decode(Preferences.serializer(), send("PATCH", "preferences", jsonBody(PreferenceChanges.serializer(), changes)).body)

    @Throws(Exception::class)
    suspend fun latestBriefing(): Briefing? = get<LatestBriefing>("briefings/latest").briefing

    // Highlight review

    @Throws(Exception::class)
    suspend fun review(): DailyReview = get("review")

    @Throws(Exception::class)
    suspend fun answerReview(annotationId: String, result: ReviewResult) {
        send("POST", "review/${encode(annotationId)}", jsonBody(ReviewAnswer.serializer(), ReviewAnswer(result.wire)))
    }

    // Studio

    @Throws(Exception::class)
    suspend fun aiStatus(): AiStatus = get("ai/status")

    /** The article's summary: made once on the instance, then reused. */
    @Throws(Exception::class)
    suspend fun summary(entryId: String): Artifact = decode(Artifact.serializer(), send("POST", "entries/${encode(entryId)}/summary", null).body)

    @Throws(Exception::class)
    suspend fun artifacts(entryId: String? = null, notebookId: String? = null): List<Artifact> {
        val query = entryId?.let { "entryId=${encode(it)}" } ?: "notebookId=${encode(notebookId ?: error("Give an entry or a notebook"))}"
        return get<ArtifactList>("ai/artifacts?$query").items
    }

    @Throws(Exception::class)
    suspend fun requestArtifact(kind: String, entryId: String? = null, notebookId: String? = null, language: String? = null, regenerate: Boolean = false): Artifact {
        val body = jsonBody(ArtifactRequest.serializer(), ArtifactRequest(kind, entryId, notebookId, language, regenerate.takeIf { it }))
        return decode(Artifact.serializer(), send("POST", "ai/artifacts", body).body)
    }

    @Throws(Exception::class)
    suspend fun artifact(id: String): Artifact = get("ai/artifacts/${encode(id)}")

    /** The conversation so far about an article, a notebook, or the library. */
    @Throws(Exception::class)
    suspend fun thread(target: AskTarget): Thread = get("ai/ask?${targetQuery(target)}")

    @Throws(Exception::class)
    suspend fun clearThread(target: AskTarget) {
        send("DELETE", "ai/ask?${targetQuery(target)}", null)
    }

    /**
     * Asks a question, streaming the answer: [onText] receives each piece as it is written. Returns
     * the saved answer with the sources it cites.
     */
    @Throws(Exception::class)
    suspend fun ask(target: AskTarget, question: String, threadId: String? = null, onText: (String) -> Unit = {}): Pair<String, ThreadMessage> {
        val body = buildJsonObject {
            when (target) {
                is AskTarget.Article -> put("entryId", target.entryId)
                is AskTarget.Notebook -> put("notebookId", target.notebookId)
                is AskTarget.Library -> putJsonObject("library") { target.tag?.let { put("tag", it) } }
            }
            put("question", question)
            threadId?.let { put("threadId", it) }
        }.toString()
        var answer: Pair<String, ThreadMessage>? = null
        var failure: String? = null
        val response = request("POST", "ai/ask", HttpBody.json(body), streaming = true) { line ->
            val event = runCatching { json.decodeFromString(AskEvent.serializer(), line) }.getOrNull() ?: return@request
            when (event.type) {
                "delta" -> event.text?.let(onText)
                "done" -> event.message?.let { answer = (event.threadId ?: "") to json.decodeFromJsonElement(ThreadMessage.serializer(), it) }
                "error" -> failure = (event.message as? JsonPrimitive)?.contentOrNull ?: "The question could not be answered."
            }
        }
        failure?.let { throw WallabyException(it, response.status, "ask_failed") }
        return answer ?: throw WallabyException("The answer was cut off. Try again.", response.status, "ask_failed")
    }

    // Annotations

    @Throws(Exception::class)
    suspend fun annotations(entryId: String): List<Annotation> = get("entries/${encode(entryId)}/annotations")

    /** Highlights [quote]; [prefix] and [suffix] (up to 32 characters around it) tell repeated passages apart. */
    @Throws(Exception::class)
    suspend fun highlight(entryId: String, quote: String, prefix: String? = null, suffix: String? = null, note: String? = null): Annotation {
        val body = jsonBody(QuoteAnnotation.serializer(), QuoteAnnotation(quote, prefix?.takeLast(32), suffix?.take(32), note?.takeIf { it.isNotBlank() }))
        return decode(Annotation.serializer(), send("POST", "entries/${encode(entryId)}/annotations", body).body)
    }

    // Books

    /** The paper books the reader added passages to, most recent first. */
    @Throws(Exception::class)
    suspend fun books(): List<Book> = get<BookList>("books").items

    /**
     * Adds a passage scanned or typed from a paper book to that book (created with its first
     * passage) as a highlight. The instance joins the lines and hyphenated words of recognized text.
     */
    @Throws(Exception::class)
    suspend fun addPassage(title: String, author: String, passage: String, note: String, page: Int?): BookPassage {
        val body = jsonBody(PassageRequest.serializer(), PassageRequest(title.trim(), author.trim().ifEmpty { null }, passage, note.trim().ifEmpty { null }, page))
        return decode(BookPassage.serializer(), send("POST", "books/passages", body).body)
    }

    // Feeds

    /** The reader's RSS and Atom subscriptions, by title. */
    @Throws(Exception::class)
    suspend fun feeds(): List<Feed> = get<FeedList>("feeds").items

    /**
     * Follows a site: [url] may be its feed or a page that links to one. Fails with the code
     * `feed_not_found` when there is no feed, or `feed_unavailable` when it could not be fetched.
     */
    @Throws(Exception::class)
    suspend fun subscribe(url: String, tags: List<String> = emptyList()): Subscribed {
        val response = send("POST", "feeds", jsonBody(FeedRequest.serializer(), FeedRequest(url, tags.ifEmpty { null })))
        return Subscribed(decode(Feed.serializer(), response.body), created = response.status == 201)
    }

    @Throws(Exception::class)
    suspend fun unsubscribe(id: String) {
        send("DELETE", "feeds/${encode(id)}", null)
    }

    /** The version the instance runs, for a bug report. */
    @Throws(Exception::class)
    suspend fun serverVersion(): String = get<ServiceStatus>("health/live").version

    /** The reader's tags, by label. */
    @Throws(Exception::class)
    suspend fun tags(): List<LibraryTag> = get("tags")

    @Throws(Exception::class)
    suspend fun updateAnnotation(id: String, note: String): Annotation =
        decode(Annotation.serializer(), send("PATCH", "annotations/${encode(id)}", jsonBody(AnnotationText.serializer(), AnnotationText(note))).body)

    @Throws(Exception::class)
    suspend fun deleteAnnotation(id: String) {
        send("DELETE", "annotations/${encode(id)}", null)
    }

    // Usage

    /** Reports what the reader did (no article text); the instance ignores it when they turned metrics off. */
    @Throws(Exception::class)
    suspend fun reportUsage(events: List<UsageEvent>) {
        if (events.isEmpty()) return
        events.chunked(50).forEach { send("POST", "usage", jsonBody(UsageReport.serializer(), UsageReport(it))) }
    }

    /**
     * Downloads a file the instance serves, such as a speech model named in a plan's `download`
     * (`/api/speech-models/…`), a chunk at a time. Only paths on this instance: the token goes nowhere else.
     */
    @Throws(Exception::class)
    suspend fun download(url: String, onBytes: suspend (ByteArray, Int) -> Unit) {
        require(url.startsWith("/api/") && ".." !in url) { "Not a file on this instance: $url" }
        val requestId = newRequestId()
        val headers = mapOf("Authorization" to "Bearer ${connection.token}", "Accept" to "application/octet-stream", "X-Request-Id" to requestId)
        val response = try {
            transport.download("${connection.baseUrl}$url", headers, onBytes)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: WallabyException) {
            throw error
        } catch (error: Exception) {
            throw WallabyException("Could not download the voice from your Wallaby instance. Check your connection.", cause = error, requestId = requestId)
        }
        if (response.status in 200..299) return
        if (response.status == 401) onRejected?.invoke()
        throw failure(response, requestId).also { Diagnostics.warn("api.failed", it, "GET download") }
    }

    /**
     * An image an article shows, as a `data:` URI, for reading offline; null when it isn't an image,
     * can't be fetched, or is larger than [maxBytes]. A path is on this instance (`/media/…?access=…`,
     * a signed link the API's entries carry, so it loads without signing in); the token is never sent,
     * to the instance or to the sites images come from.
     */
    suspend fun image(address: String, maxBytes: Int): String? {
        var url = when {
            address.startsWith("https://") || address.startsWith("http://") -> address
            address.startsWith("/") && !address.startsWith("//") -> connection.baseUrl + address
            else -> return null
        }
        val bytes = okio.Buffer()
        var response: HttpResponse
        var hops = 0
        val instanceHost = hostOf(connection.baseUrl)
        while (true) {
            // Not a device on the phone's own network, unless that is where the instance is.
            val host = hostOf(url) ?: return null
            if (host != instanceHost && isPrivateHost(host)) return null
            bytes.clear()
            response = try {
                transport.download(url, mapOf("Accept" to "image/*")) { chunk, count ->
                    if (bytes.size + count > maxBytes) throw TooLarge()
                    bytes.write(chunk, 0, count)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                return null
            }
            // The client doesn't follow redirects (the API never needs to); image hosts often do.
            val next = response.header("Location")?.takeIf { response.status in 300..399 } ?: break
            if (++hops > 3) return null
            url = resolve(url, next) ?: return null
        }
        val type = response.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
        if (response.status !in 200..299 || type == null || !type.startsWith("image/") || bytes.size == 0L) return null
        @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
        return "data:$type;base64," + kotlin.io.encoding.Base64.encode(bytes.readByteArray())
    }

    private class TooLarge : Exception()

    /** [location] from a redirect, made absolute against [from]; only to http(s). */
    private fun resolve(from: String, location: String): String? = when {
        location.startsWith("https://") || location.startsWith("http://") -> location
        location.startsWith("//") -> from.substringBefore("//") + location
        location.startsWith("/") -> from.substringBefore("://") + "://" + from.substringAfter("://").substringBefore("/") + location
        else -> null
    }

    // Plumbing

    internal suspend inline fun <reified T> get(path: String): T = decode(send("GET", path, null).body)

    private suspend inline fun <reified T> conditional(path: String, etag: String?): Fetched<T> {
        val response = request("GET", path, null, extraHeaders = etag?.let { mapOf("If-None-Match" to it) }.orEmpty(), allow = setOf(304))
        if (response.status == 304) return Fetched.NotModified
        return Fetched.Fresh(decode(response.body), response.header("ETag"))
    }

    internal suspend fun send(method: String, path: String, body: HttpBody?): HttpResponse = request(method, path, body)

    private suspend fun request(
        method: String,
        path: String,
        body: HttpBody?,
        extraHeaders: Map<String, String> = emptyMap(),
        allow: Set<Int> = emptySet(),
        streaming: Boolean = false,
        onLine: suspend (String) -> Unit = {},
    ): HttpResponse {
        val requestId = newRequestId()
        val headers = buildMap {
            put("Authorization", "Bearer ${connection.token}")
            put("X-Request-Id", requestId)
            put("Accept", if (streaming) "application/x-ndjson" else "application/json")
            if (body != null) put("Content-Type", body.contentType)
            putAll(extraHeaders)
        }
        val url = "${connection.baseUrl}/api/$path"
        val response = try {
            if (streaming) transport.stream(method, url, headers, body, onLine) else transport.send(method, url, headers, body)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val failed = WallabyException("Could not reach your Wallaby instance. Check the address and your connection.", cause = error, requestId = requestId)
            Diagnostics.info("api.unreachable", "$method ${path.substringBefore('?')} ${Diagnostics.describe(failed)}")
            throw failed
        }
        if (response.status in 200..299 || response.status in allow) return response
        if (response.status == 401) onRejected?.invoke()
        val failed = failure(response, requestId)
        Diagnostics.warn("api.failed", failed, "$method ${path.substringBefore('?')}")
        throw failed
    }

    /**
     * A successful answer that isn't the JSON expected: something in front of the instance (a
     * proxy's page) or a mismatched version. Thrown as a failure to try again, not a crash.
     */
    internal fun <T> decode(deserializer: kotlinx.serialization.DeserializationStrategy<T>, body: String): T = try {
        json.decodeFromString(deserializer, body)
    } catch (error: IllegalArgumentException) {
        // SerializationException is an IllegalArgumentException.
        throw WallabyException("Your instance's answer could not be read. Check the address points at Wallaby.", 200, "bad_response", error)
            .also { Diagnostics.warn("api.bad_response", it) }
    }

    internal inline fun <reified T> decode(body: String): T = decode(kotlinx.serialization.serializer<T>(), body)

    private fun failure(response: HttpResponse, requestId: String): WallabyException {
        val error = runCatching { json.decodeFromString(ApiErrorBody.serializer(), response.body).error }.getOrNull()
        val code = error?.code
        val message = when (response.status) {
            401 -> "Your API token was rejected or revoked. Connect again with a new token from Settings."
            404 -> if (code == "not_found") error.message ?: "Not found" else "This address does not expose the Wallaby API."
            else -> error?.message?.takeIf { it.isNotBlank() } ?: "Your instance returned HTTP ${response.status}. Try again later."
        }
        return WallabyException(message, response.status, code, requestId = requestId)
    }

    private fun targetQuery(target: AskTarget): String = when (target) {
        is AskTarget.Article -> "entryId=${encode(target.entryId)}"
        is AskTarget.Notebook -> "notebookId=${encode(target.notebookId)}"
        is AskTarget.Library -> "library=1" + (target.tag?.let { "&tag=${encode(it)}" } ?: "")
    }

    private fun <T> jsonBody(serializer: kotlinx.serialization.KSerializer<T>, value: T) = HttpBody.json(json.encodeToString(serializer, value))

    private fun encode(value: String): String = value.encodeURLParameter()
}

/** A fresh id for `X-Request-Id`: 16 random hex digits, enough to tell requests apart in a log. */
internal fun newRequestId(): String = Random.nextLong().toULong().toString(16).padStart(16, '0')

/** Builds a `multipart/form-data` body with one file and the tags. */
internal fun multipart(fileName: String, bytes: ByteArray, type: String, tags: List<String>, boundary: String = "wallaby-${Random.nextLong().toULong().toString(16)}"): HttpBody {
    val safeName = fileName.replace(Regex("[\"\\r\\n\\\\]"), "_")
    val head = buildString {
        if (tags.isNotEmpty()) {
            append("--$boundary\r\nContent-Disposition: form-data; name=\"tags\"\r\n\r\n")
            append(tags.joinToString(",")).append("\r\n")
        }
        append("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"$safeName\"\r\nContent-Type: $type\r\n\r\n")
    }.encodeToByteArray()
    val tail = "\r\n--$boundary--\r\n".encodeToByteArray()
    return HttpBody(head + bytes + tail, "multipart/form-data; boundary=$boundary")
}

/** Ktor with the platform's engine: no redirects, so the token goes only to the connected address, and a 30-second budget. */
class KtorTransport(private val client: HttpClient = defaultClient) : HttpTransport {
    override suspend fun send(method: String, url: String, headers: Map<String, String>, body: HttpBody?): HttpResponse =
        client.prepareRequest(url) { configure(method, headers, body) }.execute { response ->
            HttpResponse(response.status.value, response.bodyAsText(), response.headers.entries().associate { it.key to it.value.joinToString(",") })
        }

    override suspend fun stream(method: String, url: String, headers: Map<String, String>, body: HttpBody?, onLine: suspend (String) -> Unit): HttpResponse =
        client.prepareRequest(url) {
            configure(method, headers, body)
            // An answer can take a while to write; the connection is still bounded.
            timeout { requestTimeoutMillis = 180_000 }
        }.execute { response ->
            val responseHeaders = response.headers.entries().associate { it.key to it.value.joinToString(",") }
            if (response.status.value !in 200..299) return@execute HttpResponse(response.status.value, response.bodyAsText(), responseHeaders)
            val channel = response.bodyAsChannel()
            while (true) {
                val line = channel.readUTF8Line() ?: break
                if (line.isNotBlank()) onLine(line)
            }
            HttpResponse(response.status.value, "", responseHeaders)
        }

    override suspend fun download(url: String, headers: Map<String, String>, onBytes: suspend (ByteArray, Int) -> Unit): HttpResponse =
        client.prepareRequest(url) {
            configure("GET", headers, null)
            // A 127 MB model on a slow connection: bounded by the time between bytes, not the whole download.
            timeout {
                requestTimeoutMillis = 60 * 60_000L
                socketTimeoutMillis = 60_000L
            }
        }.execute { response ->
            val responseHeaders = response.headers.entries().associate { it.key to it.value.joinToString(",") }
            if (response.status.value !in 200..299) return@execute HttpResponse(response.status.value, response.bodyAsText(), responseHeaders)
            val channel = response.bodyAsChannel()
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = channel.readAvailable(buffer, 0, buffer.size)
                if (count == -1) break
                if (count > 0) onBytes(buffer, count)
            }
            HttpResponse(response.status.value, "", responseHeaders)
        }

    private fun io.ktor.client.request.HttpRequestBuilder.configure(method: String, headers: Map<String, String>, body: HttpBody?) {
        this.method = HttpMethod.parse(method)
        headers.forEach { (name, value) -> if (!name.equals("Content-Type", ignoreCase = true)) this.headers.append(name, value) }
        // Ktor sets Content-Type from the body itself, and refuses it as a plain header.
        if (body != null) setBody(ByteArrayContent(body.bytes, ContentType.parse(body.contentType)))
    }

    private companion object {
        val defaultClient by lazy {
            HttpClient {
                followRedirects = false
                expectSuccess = false
                install(HttpTimeout) {
                    connectTimeoutMillis = 15_000
                    requestTimeoutMillis = 30_000
                }
                // A dropped connection (a phone changing networks, an instance restarting) is retried
                // for reads only: a repeated write could save or queue something twice.
                install(HttpRequestRetry) {
                    retryOnExceptionIf(maxRetries = 2) { request, cause ->
                        request.method == HttpMethod.Get && cause !is kotlinx.coroutines.CancellationException
                    }
                    exponentialDelay(base = 2.0, maxDelayMs = 4_000)
                }
            }
        }
    }
}
