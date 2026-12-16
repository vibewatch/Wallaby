package com.vibewatch.wallaby.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI

/**
 * Article preview images. They are public addresses the reader would load
 * anyway (or Wallaby's own /media copies, served without credentials), so no
 * token is ever sent; redirects are followed only to other web addresses, and
 * images are capped in size and downsampled before they are kept in memory.
 */
internal object PreviewImages {
    private const val MAX_BYTES = 6 * 1024 * 1024
    private val cache = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    private val failed = mutableSetOf<String>()

    fun cached(url: String): Bitmap? = cache.get(url)

    /** The connected instance's host: its pictures may be on the phone's own network, others' not. */
    @Volatile var instanceHost: String? = null

    /** Forgets every picture, on disconnecting or switching account. */
    fun clear() {
        cache.evictAll()
        synchronized(failed) { failed.clear() }
    }

    /**
     * Whether [host] is this phone or a device on its network (by name, or by any address it resolves
     * to), and not the instance: an article's pictures can't make the phone send requests there.
     */
    private fun refused(host: String): Boolean {
        if (host == instanceHost) return false
        if (com.vibewatch.wallaby.core.api.isPrivateHost(host)) return true
        val addresses = runCatching { java.net.InetAddress.getAllByName(host) }.getOrNull() ?: return true
        return addresses.any { it.isLoopbackAddress || it.isAnyLocalAddress || it.isLinkLocalAddress || it.isSiteLocalAddress ||
            com.vibewatch.wallaby.core.api.isPrivateHost(it.hostAddress.orEmpty().substringBefore('%')) }
    }

    /**
     * Gives memory back when the system asks: a quarter is kept once no screen shows (coming back
     * redraws the cards on screen without decoding again), none once the app is in the background,
     * where a smaller process is less likely to be killed and started again from cold.
     */
    fun trim(level: Int) {
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            cache.evictAll()
            synchronized(failed) { failed.clear() }
        } else if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            cache.trimToSize(cache.maxSize() / 4)
        }
    }

    suspend fun load(url: String, targetWidth: Int): Bitmap? = withContext(Dispatchers.IO) {
        cache.get(url)?.let { return@withContext it }
        if (synchronized(failed) { url in failed }) return@withContext null
        val bitmap = runCatching { fetch(url, targetWidth) }.getOrNull()
        if (bitmap == null) synchronized(failed) { failed += url } else {
            // Uploaded to the GPU now, off the main thread, rather than in the first frame that draws
            // it, where a card scrolling into view would wait for it.
            bitmap.prepareToDraw()
            cache.put(url, bitmap)
        }
        bitmap
    }

    private fun fetch(url: String, targetWidth: Int): Bitmap? {
        var address = url
        repeat(4) {
            val scheme = URI(address).scheme?.lowercase()
            if (scheme != "https" && scheme != "http") return null
            if (refused(URI(address).host?.lowercase()?.removePrefix("[")?.removeSuffix("]") ?: return null)) return null
            val connection = URI(address).toURL().openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Accept", "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8")
            // The body is read to its end or closed rather than the connection disconnected, so the
            // connection goes back to the pool: the next image from the same host skips a new TLS handshake.
            val status = connection.responseCode
            if (status !in 200..299) {
                runCatching { (connection.errorStream ?: connection.inputStream)?.use { it.skip(Long.MAX_VALUE) } }
                if (status !in 300..399) return null
                address = URI(address).resolve(connection.getHeaderField("Location") ?: return null).toString()
                return@repeat
            }
            val bytes = connection.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                    if (out.size() > MAX_BYTES) { connection.disconnect(); return null }
                }
                out.toByteArray()
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0) return null
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= targetWidth) sample *= 2
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        }
        return null
    }
}

private val WIDTH_PARAMETER = Regex("(^|&)w=")

/**
 * Resolves a preview address against the instance, for images Wallaby stored itself under /media/;
 * those are asked for as a [width]-pixel thumbnail (`w`), a small fraction of the original's bytes
 * to download and decode.
 */
internal fun previewAddress(baseUrl: String, image: String?, width: Int = 320): String? {
    if (image.isNullOrBlank()) return null
    val address = runCatching { URI("$baseUrl/").resolve(image.trim()) }.getOrNull() ?: return null
    val text = address.toString().takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
    val stored = text.startsWith("${baseUrl.trimEnd('/')}/media/") && address.rawQuery?.let { WIDTH_PARAMETER.containsMatchIn(it) } != true
    return if (stored) "$text${if (address.rawQuery == null) "?" else "&"}w=$width" else text
}

/**
 * Shows [url] once it has loaded, fading it in; until then, and if it never
 * loads, [placeholder] is shown instead.
 */
@Composable
fun RemoteImage(
    url: String?,
    modifier: Modifier = Modifier,
    targetWidth: Int = 480,
    contentScale: ContentScale = ContentScale.Crop,
    placeholder: @Composable () -> Unit = {},
) {
    val cached = remember(url) { url?.let { PreviewImages.cached(it)?.asImageBitmap() } }
    var image by remember(url) { mutableStateOf(cached) }
    // An image already in memory shows at once; one that arrives fades in, drawn with a changing
    // alpha rather than composed again each frame.
    val alpha = remember(url) { Animatable(if (cached != null) 1f else 0f) }
    LaunchedEffect(url) {
        if (url != null && image == null) {
            image = PreviewImages.load(url, targetWidth)?.asImageBitmap() ?: return@LaunchedEffect
            alpha.animateTo(1f, tween(260))
        }
    }
    val faded by remember(url) { derivedStateOf { alpha.value >= 1f } }
    val shown = image
    Box(modifier) {
        if (shown == null || !faded) placeholder()
        shown?.let { Image(it, contentDescription = null, contentScale = contentScale, modifier = Modifier.matchParentSize().graphicsLayer { this.alpha = alpha.value }) }
    }
}
