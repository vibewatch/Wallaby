package com.vibewatch.wallaby.data

import com.vibewatch.wallaby.speech.SpeechPlanPage
import com.vibewatch.wallaby.speech.speechPlanFrom
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder

data class Connection(val baseUrl: String, val token: String)

data class HttpResponse(val status: Int, val body: String)

/** Sends one request; swapped for a fake in tests. */
fun interface HttpTransport {
    fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse
}

/** A failure with a message written for the reader. */
class WallabyException(message: String, val status: Int = 0, val code: String? = null) : IOException(message)

/** The Wallaby JSON API (docs/API.md), authenticated with a personal API token. */
class WallabyApi(private val connection: Connection, private val transport: HttpTransport = UrlConnectionTransport) {
    val baseUrl: String get() = connection.baseUrl

    /** Called, from a background thread, when the instance rejects the token: it was revoked or the password was reset. */
    var onRejected: (() -> Unit)? = null

    /** Confirms the address is a Wallaby instance and the token is accepted. */
    suspend fun verify() {
        pageFrom(request("GET", "entries?perPage=1"))
    }

    suspend fun entries(view: LibraryView, query: String = "", page: Int = 1, perPage: Int = 30): EntryPage {
        val search = if (query.isBlank()) "" else "&q=${encode(query.trim())}"
        // A search looks through the whole library, as the web app's search box does.
        val scope = if (query.isBlank()) view.apiName else "all"
        return pageFrom(request("GET", "entries?view=$scope&page=$page&perPage=$perPage$search"))
    }

    suspend fun entry(id: String): Entry = entryFrom(request("GET", "entries/${encode(id)}?include=content"))

    /** Saves a link; [SaveResult.created] is false when it was already in the library. */
    suspend fun save(url: String, tags: List<String> = emptyList()): SaveResult {
        val body = JSONObject().put("url", url).apply { if (tags.isNotEmpty()) put("tags", JSONArray(tags)) }
        val response = send("POST", "entries", body)
        return SaveResult(entryFrom(JSONObject(response.body)), created = response.status == 201)
    }

    suspend fun update(id: String, archived: Boolean? = null, starred: Boolean? = null, tags: List<String>? = null): Entry {
        val body = JSONObject().apply {
            archived?.let { put("archived", it) }
            starred?.let { put("starred", it) }
            tags?.let { put("tags", JSONArray(it)) }
        }
        return entryFrom(JSONObject(send("PATCH", "entries/${encode(id)}", body).body))
    }

    suspend fun delete(id: String) {
        send("DELETE", "entries/${encode(id)}", null)
    }

    /** Records how far the article has been read, as a fraction; the server only moves it forward. */
    suspend fun progress(id: String, fraction: Double) {
        send("POST", "entries/${encode(id)}/progress", JSONObject().put("progress", fraction.coerceIn(0.0, 1.0)))
    }

    /**
     * How to speak paragraphs [from] to [from] + [count] of an entry with the natural voice: the
     * model's inputs and each word's tokens. The audio is made on the phone.
     */
    suspend fun speech(id: String, voice: String, from: Int, count: Int = 4): SpeechPlanPage =
        speechPlanFrom(request("GET", "entries/${encode(id)}/speech?voice=${encode(voice)}&from=$from&count=$count"))

    private suspend fun request(method: String, path: String): JSONObject = JSONObject(send(method, path, null).body)

    private suspend fun send(method: String, path: String, body: JSONObject?): HttpResponse = withContext(Dispatchers.IO) {
        val headers = buildMap {
            put("Authorization", "Bearer ${connection.token}")
            put("Accept", "application/json")
            if (body != null) put("Content-Type", "application/json")
        }
        val response = try {
            transport.send(method, "${connection.baseUrl}/api/$path", headers, body?.toString())
        } catch (error: IOException) {
            throw WallabyException("Could not reach your Wallaby instance. Check the address and your connection.")
        }
        if (response.status in 200..299) return@withContext response
        if (response.status == 401) onRejected?.invoke()
        throw failure(response)
    }

    private fun failure(response: HttpResponse): WallabyException {
        val error = runCatching { JSONObject(response.body).getJSONObject("error") }.getOrNull()
        val code = error?.optString("code")
        val message = when (response.status) {
            401 -> "Your API token was rejected or revoked. Connect again with a new token from Settings."
            404 -> if (code == "not_found") error?.optString("message") ?: "Not found" else "This address does not expose the Wallaby API."
            else -> error?.optString("message")?.takeIf { it.isNotBlank() } ?: "Your instance returned HTTP ${response.status}. Try again later."
        }
        return WallabyException(message, response.status, code)
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}

data class SaveResult(val entry: Entry, val created: Boolean)

/** HttpURLConnection, which ships with Android: no redirects, a 30-second budget, no caching of private data. */
object UrlConnectionTransport : HttpTransport {
    override fun send(method: String, url: String, headers: Map<String, String>, body: String?): HttpResponse {
        val connection = URI(url).toURL().openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            headers.forEach(connection::setRequestProperty)
            if (body != null) {
                connection.doOutput = true
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            return HttpResponse(status, text)
        } finally {
            connection.disconnect()
        }
    }
}
