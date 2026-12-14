package com.vibewatch.wallaby.core.api

import com.vibewatch.wallaby.core.speech.SpeechPlanPage
import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.content.TextContent
import io.ktor.http.encodeURLParameter
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json

data class Connection(val baseUrl: String, val token: String)

class HttpResponse(val status: Int, val body: String)

/** Sends one request; swapped for a fake in tests. */
fun interface HttpTransport {
    suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse
}

/** A failure with a message written for the reader. */
class WallabyException(message: String, val status: Int = 0, val code: String? = null) : Exception(message)

internal val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

/** The Wallaby JSON API (docs/API.md), authenticated with a personal API token. */
class WallabyApi(private val connection: Connection, private val transport: HttpTransport = KtorTransport()) {
    val baseUrl: String get() = connection.baseUrl

    /** Called when the instance rejects the token: it was revoked or the password was reset. */
    var onRejected: (() -> Unit)? = null

    /** Confirms the address is a Wallaby instance and the token is accepted. */
    suspend fun verify() {
        get<EntryPage>("entries?perPage=1")
    }

    suspend fun entries(view: LibraryView, query: String = "", page: Int = 1, perPage: Int = 30): EntryPage {
        val search = if (query.isBlank()) "" else "&q=${encode(query.trim())}"
        // A search looks through the whole library, as the web app's search box does.
        val scope = if (query.isBlank()) view.apiName else "all"
        return get("entries?view=$scope&page=$page&perPage=$perPage$search")
    }

    suspend fun entry(id: String): Entry = get("entries/${encode(id)}?include=content")

    /** Saves a link; [SaveResult.created] is false when it was already in the library. */
    suspend fun save(url: String, tags: List<String> = emptyList()): SaveResult {
        val response = send("POST", "entries", json.encodeToString(SaveRequest.serializer(), SaveRequest(url, tags.ifEmpty { null })))
        return SaveResult(json.decodeFromString(Entry.serializer(), response.body), created = response.status == 201)
    }

    suspend fun update(id: String, archived: Boolean? = null, starred: Boolean? = null, tags: List<String>? = null): Entry {
        val body = json.encodeToString(EntryChanges.serializer(), EntryChanges(archived, starred, tags))
        return json.decodeFromString(Entry.serializer(), send("PATCH", "entries/${encode(id)}", body).body)
    }

    suspend fun delete(id: String) {
        send("DELETE", "entries/${encode(id)}", null)
    }

    /**
     * Records how far the article has been read, as a fraction, and the paragraph last listened to.
     * The server only moves reading progress forward.
     */
    suspend fun progress(id: String, fraction: Double? = null, paragraph: Int? = null) {
        send("POST", "entries/${encode(id)}/progress", json.encodeToString(ProgressReport.serializer(), ProgressReport(fraction?.coerceIn(0.0, 1.0), paragraph)))
    }

    /**
     * How to speak paragraphs [from] to [from] + [count] of an entry with the natural voice: the
     * model's inputs and each word's tokens. The audio is made on the phone.
     */
    suspend fun speech(id: String, voice: String, from: Int, count: Int = 4): SpeechPlanPage =
        get("entries/${encode(id)}/speech?voice=${encode(voice)}&from=$from&count=$count")

    internal suspend inline fun <reified T> get(path: String): T = json.decodeFromString(send("GET", path, null).body)

    internal suspend fun send(method: String, path: String, body: String?): HttpResponse {
        val headers = buildMap {
            put("Authorization", "Bearer ${connection.token}")
            put("Accept", "application/json")
            if (body != null) put("Content-Type", "application/json")
        }
        val response = try {
            transport.send(method, "${connection.baseUrl}/api/$path", headers, body)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            throw WallabyException("Could not reach your Wallaby instance. Check the address and your connection.")
        }
        if (response.status in 200..299) return response
        if (response.status == 401) onRejected?.invoke()
        throw failure(response)
    }

    private fun failure(response: HttpResponse): WallabyException {
        val error = runCatching { json.decodeFromString(ApiErrorBody.serializer(), response.body).error }.getOrNull()
        val code = error?.code
        val message = when (response.status) {
            401 -> "Your API token was rejected or revoked. Connect again with a new token from Settings."
            404 -> if (code == "not_found") error.message ?: "Not found" else "This address does not expose the Wallaby API."
            else -> error?.message?.takeIf { it.isNotBlank() } ?: "Your instance returned HTTP ${response.status}. Try again later."
        }
        return WallabyException(message, response.status, code)
    }

    private fun encode(value: String): String = value.encodeURLParameter()
}

/** Ktor with the platform's engine: no redirects, so the token goes only to the connected address, and a 30-second budget. */
class KtorTransport(private val client: HttpClient = defaultClient) : HttpTransport {
    override suspend fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse {
        val response = client.request(url) {
            this.method = HttpMethod.parse(method)
            headers.forEach { (name, value) -> if (!name.equals("Content-Type", ignoreCase = true)) this.headers.append(name, value) }
            // Ktor sets Content-Type from the body itself, and refuses it as a plain header.
            if (body != null) setBody(TextContent(body, ContentType.parse(headers["Content-Type"] ?: "application/json")))
        }
        return HttpResponse(response.status.value, response.bodyAsText())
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
            }
        }
    }
}
