package com.vibewatch.wallaby.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.ImageBitmap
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

    suspend fun load(url: String, targetWidth: Int): Bitmap? = withContext(Dispatchers.IO) {
        cache.get(url)?.let { return@withContext it }
        if (synchronized(failed) { url in failed }) return@withContext null
        val bitmap = runCatching { fetch(url, targetWidth) }.getOrNull()
        if (bitmap == null) synchronized(failed) { failed += url } else cache.put(url, bitmap)
        bitmap
    }

    private fun fetch(url: String, targetWidth: Int): Bitmap? {
        var address = url
        repeat(4) {
            val scheme = URI(address).scheme?.lowercase()
            if (scheme != "https" && scheme != "http") return null
            val connection = URI(address).toURL().openConnection() as HttpURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 10_000
                connection.readTimeout = 15_000
                connection.setRequestProperty("Accept", "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8")
                val status = connection.responseCode
                if (status in 300..399) {
                    address = URI(address).resolve(connection.getHeaderField("Location") ?: return null).toString()
                    return@repeat
                }
                if (status !in 200..299) return null
                val bytes = connection.inputStream.use { input ->
                    val out = ByteArrayOutputStream()
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        out.write(buffer, 0, read)
                        if (out.size() > MAX_BYTES) return null
                    }
                    out.toByteArray()
                }
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                if (bounds.outWidth <= 0) return null
                var sample = 1
                while (bounds.outWidth / (sample * 2) >= targetWidth) sample *= 2
                return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            } finally {
                connection.disconnect()
            }
        }
        return null
    }
}

/**
 * Resolves a preview address against the instance, for images Wallaby stored itself under /media/;
 * those are asked for as a [width]-pixel thumbnail (`w`), a small fraction of the original's bytes
 * to download and decode. (An instance that doesn't make thumbnails sends the original.)
 */
internal fun previewAddress(baseUrl: String, image: String?, width: Int = 320): String? {
    if (image.isNullOrBlank()) return null
    val address = runCatching { URI("$baseUrl/").resolve(image.trim()) }.getOrNull() ?: return null
    val text = address.toString().takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
    val stored = text.startsWith("${baseUrl.trimEnd('/')}/media/") && address.rawQuery?.let { Regex("(^|&)w=").containsMatchIn(it) } != true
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
    var image by remember(url) { mutableStateOf<ImageBitmap?>(url?.let { PreviewImages.cached(it)?.asImageBitmap() }) }
    val alpha by animateFloatAsState(if (image == null) 0f else 1f, tween(260), label = "image")
    LaunchedEffect(url) {
        if (url != null && image == null) image = PreviewImages.load(url, targetWidth)?.asImageBitmap()
    }
    Box(modifier) {
        if (image == null || alpha < 1f) placeholder()
        image?.let { Image(it, contentDescription = null, contentScale = contentScale, modifier = Modifier.matchParentSize().alpha(alpha)) }
    }
}
