package com.vibewatch.wallaby.core.reader

import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.HttpBody
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.HttpTransport
import com.vibewatch.wallaby.core.api.WallabyApi
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ArticleImagesTest {
    private val html = """<p>Bees.</p><img src="https://img.example/a.jpg?w=1&amp;h=2" srcset="https://img.example/a-2x.jpg 2x" alt="A"><figure><img alt='B' src='/media/b'></figure><img src="data:image/png;base64,AA=="><img src="https://img.example/a.jpg?w=1&amp;h=2">"""
    private val entry = Entry(id = "e1", url = "https://example.com/e1", title = "Bees", content = html, previewImage = "https://img.example/hero.jpg")

    @Test fun listsTheImagesOnceWithThePreviewTheReaderShows() {
        assertEquals(listOf("https://img.example/hero.jpg", "https://img.example/a.jpg?w=1&h=2", "/media/b"), ArticleImages.sources(entry))
        // The article opens with its preview: the reader doesn't show it twice, so it isn't kept.
        assertEquals(listOf("https://img.example/a.jpg?w=1&h=2", "/media/b"), ArticleImages.sources(entry.copy(previewImage = "https://img.example/330px-a.jpg")))
    }

    @Test fun putsKeptCopiesInPlaceAndDropsTheOtherSizes() {
        val inlined = ArticleImages.inline(entry, mapOf("https://img.example/a.jpg?w=1&h=2" to "data:image/jpeg;base64,QQ==", "https://img.example/hero.jpg" to "data:image/jpeg;base64,SA=="))
        val content = inlined.content!!
        assertEquals(2, Regex("""src="data:image/jpeg;base64,QQ=="""").findAll(content).count())
        assertFalse("srcset" in content)
        assertTrue("src='/media/b'" in content, "an image not kept keeps its address")
        assertEquals("data:image/jpeg;base64,SA==", inlined.previewImage)
        assertTrue(readerDocument(inlined, dark = false, style = ReaderStyle()).contains("""<figure class="hero"><img src="data:image/jpeg;base64,SA=="""))
    }

    @Test fun fetchesImagesWithoutTheTokenAndWithinTheLimit() = runTest {
        val asked = mutableListOf<Pair<String, Map<String, String>>>()
        val transport = object : HttpTransport {
            override suspend fun send(method: String, url: String, headers: Map<String, String>, body: HttpBody?) = HttpResponse(404, "")
            override suspend fun download(url: String, headers: Map<String, String>, onBytes: suspend (ByteArray, Int) -> Unit): HttpResponse {
                asked += url to headers
                when (url) {
                    "https://img.example/moved.jpg" -> return HttpResponse(301, "", mapOf("Location" to "//cdn.example/real.jpg"))
                    "https://cdn.example/real.jpg" -> return HttpResponse(302, "", mapOf("Location" to "/media/b"))
                    "https://img.example/loop.jpg" -> return HttpResponse(302, "", mapOf("Location" to "/loop.jpg"))
                }
                val (type, bytes) = when (url) {
                    "https://cdn.example/media/b",
                    "https://w.example/media/b" -> "image/png" to ByteArray(10) { 1 }
                    "https://img.example/big.jpg" -> "image/jpeg" to ByteArray(5_000)
                    else -> "text/html" to "<html>".encodeToByteArray()
                }
                bytes.toList().chunked(1_000).forEach { onBytes(it.toByteArray(), it.size) }
                return HttpResponse(200, "", mapOf("Content-Type" to "$type; charset=binary"))
            }
        }
        val api = WallabyApi(Connection("https://w.example", "secret-token"), transport)
        assertEquals("data:image/png;base64,AQEBAQEBAQEBAQ==", api.image("/media/b", 100))
        assertNull(api.image("https://img.example/big.jpg", 4_000))
        assertNull(api.image("https://img.example/page", 4_000), "not an image")
        assertNull(api.image("//elsewhere.example/x.jpg", 4_000))
        assertNull(api.image("javascript:alert(1)", 4_000))
        // Redirects are followed, a few at most.
        assertEquals("data:image/png;base64,AQEBAQEBAQEBAQ==", api.image("https://img.example/moved.jpg", 100))
        assertNull(api.image("https://img.example/loop.jpg", 100))
        // Nothing on the phone's own network, unless it is the instance.
        asked.clear()
        assertNull(api.image("http://192.168.1.1/admin.png", 100))
        assertNull(api.image("http://localhost:8080/x.png", 100))
        assertTrue(asked.isEmpty(), "private addresses are never fetched")
        val onLan = WallabyApi(Connection("http://192.168.1.20:3000", "secret-token", null), transport)
        onLan.image("/media/b", 100)
        assertEquals("http://192.168.1.20:3000/media/b", asked.last().first)
        assertTrue(asked.none { (_, headers) -> headers.values.any { "secret-token" in it } })
    }
}
