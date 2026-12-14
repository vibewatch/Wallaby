package com.vibewatch.wallaby.playback

import android.content.ComponentName
import android.os.Looper
import androidx.media3.session.MediaBrowser
import com.google.common.util.concurrent.ListenableFuture
import androidx.media3.session.SessionToken
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.Connection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.TimeUnit

/**
 * Browses the media library the way Android Auto does, against an instance with saved articles:
 * pass `-Pandroid.testInstrumentationRunnerArguments.wallabyUrl=… -P….wallabyToken=…` (the
 * emulator reaches the host as 10.0.2.2). Skipped when neither those nor a saved connection exist.
 */
@RunWith(AndroidJUnit4::class)
class BrowseTreeTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    /** Media3 wants its calls on the main thread; the test waits for the answer on its own. */
    private fun <T> onMain(call: () -> ListenableFuture<T>): T {
        lateinit var future: ListenableFuture<T>
        InstrumentationRegistry.getInstrumentation().runOnMainSync { future = call() }
        return future.get(30, TimeUnit.SECONDS)
    }

    @Test
    fun theRootOffersTheQueueAndUnreadArticlesAndTheyArePlayable() {
        val arguments = InstrumentationRegistry.getArguments()
        val url = arguments.getString("wallabyUrl")
        val apiToken = arguments.getString("wallabyToken")
        if (context.wallaby.graph == null && url != null && apiToken != null) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { context.wallaby.connect(Connection(url, apiToken)) }
        }
        assumeTrue("Pass wallabyUrl and wallabyToken, or connect the app first", context.wallaby.graph != null)
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val browser = MediaBrowser.Builder(context, token).setApplicationLooper(Looper.getMainLooper()).buildAsync().get(20, TimeUnit.SECONDS)
        try {
            val root = onMain { browser.getLibraryRoot(null) }.value!!
            val children = onMain { browser.getChildren(root.mediaId, 0, 50, null) }.value!!
            val folders = children.filter { it.mediaMetadata.isBrowsable == true }.map { it.mediaId }
            assertEquals(listOf("queue", "unread"), folders)

            val unread = onMain { browser.getChildren("unread", 0, 20, null) }.value!!
            assertTrue("Unread should list saved articles", unread.isNotEmpty())
            unread.forEach { item ->
                assertTrue(item.mediaId.startsWith("entry:"))
                assertEquals(true, item.mediaMetadata.isPlayable)
                assertTrue(!item.mediaMetadata.title.isNullOrBlank())
            }
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { browser.release() }
        }
    }
}
