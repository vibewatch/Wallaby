package com.vibewatch.wallaby.e2e

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.os.Build
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.WorkManager
import com.vibewatch.wallaby.work.BackgroundWork
import com.vibewatch.wallaby.work.BriefingWorker
import java.time.LocalDate
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotNull
import androidx.lifecycle.Lifecycle
import com.vibewatch.wallaby.app.AppLocks
import org.junit.Assert.assertFalse
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import android.content.Intent
import androidx.core.content.pm.ShortcutManagerCompat
import com.vibewatch.wallaby.ShareActivity
import android.os.Bundle
import androidx.media3.session.SessionResult
import com.vibewatch.wallaby.core.listen.Track
import org.junit.Assert.assertTrue
import android.content.ComponentName
import android.content.Context
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.printToLog
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.android.ComposeNotIdleException
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.text.TextRange
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vibewatch.wallaby.MainActivity
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.playback.PlaybackService
import com.vibewatch.wallaby.widget.ListenWidgetUpdates
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.rules.RuleChain
import org.junit.runners.model.Statement
import org.junit.rules.TestRule
import org.junit.rules.ExternalResource
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The app against a real Wallaby instance, seeded by `apps/web/scripts/seed-mobile-e2e.ts` (the
 * same one the iOS tests use). CI starts the server and passes its address (as the emulator sees
 * it, `http://10.0.2.2:…`), token, username, and password as instrumentation arguments
 * `wallabyUrl`, `wallabyToken`, `wallabyUsername`, and `wallabyPassword`; without them these
 * tests are skipped.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class LiveServerTest {
    val compose = createEmptyComposeRule()

    /** On a failure, the screen's semantics go to logcat, which CI keeps with the test results. */
    private val dumpOnFailure = object : TestWatcher() {
        override fun failed(e: Throwable?, description: Description?) {
            runCatching { compose.onAllNodes(isRoot()).printToLog("WALLABY-E2E", maxDepth = 40) }
        }
    }

    /** Closes the app after the dump above, so a failure's screen is still there to print. */
    private val closeApp = object : ExternalResource() {
        override fun after() {
            scenario?.close()
        }
    }

    /**
     * A failed test runs once more, from a fresh start (as the iOS tests do in CI): a slow emulator
     * fails now and then for reasons outside the app. The first failure stays in logcat.
     */
    private val retryOnce = TestRule { base, description ->
        object : Statement() {
            override fun evaluate() {
                try {
                    base.evaluate()
                } catch (first: Throwable) {
                    if (first is org.junit.AssumptionViolatedException) throw first
                    android.util.Log.w("WALLABY-E2E", "Retrying ${description.methodName} after: $first", first)
                    base.evaluate()
                }
            }
        }
    }

    @get:Rule val rules: RuleChain = RuleChain.outerRule(retryOnce).around(compose).around(closeApp).around(dumpOnFailure)

    private val arguments = InstrumentationRegistry.getArguments()
    private val address: String? = arguments.getString("wallabyUrl")
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun freshInstall() {
        assumeTrue("No test instance: pass -e wallabyUrl, wallabyToken, wallabyUsername, and wallabyPassword", address != null)
        startFromTheSeededLibrary()
        dismissNotResponding(UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        InstrumentationRegistry.getInstrumentation().runOnMainSync { context.wallaby.disconnect() }
        context.getSharedPreferences("intro", Context.MODE_PRIVATE).edit().clear().commit()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor(hasTestTag("address"))
        compose.onNodeWithTag("address").performTextInput(address!!)
    }

    /** Signing in with the username and password, a wrong one first; then the introduction, page by page. */
    @Test fun signsInWithTheAccount() {
        compose.onNodeWithTag("username").performTextInput(arguments.getString("wallabyUsername")!!)
        compose.onNodeWithTag("password").performTextInput("not the password")
        // Submitted from the keyboard, as the button sits under it.
        compose.onNodeWithTag("password").performImeAction()
        waitFor(hasText("The username or password is incorrect.", substring = true))
        compose.onNodeWithTag("password").performTextReplacement(arguments.getString("wallabyPassword")!!)
        compose.onNodeWithTag("password").performImeAction()
        waitFor(hasTestTag("intro-next"))
        repeat(3) { compose.onNodeWithTag("intro-next").performClick() }
        compose.onNodeWithText("Start reading").assertExists()
        compose.onNodeWithTag("intro-next").performClick()
        waitFor(hasText("How tides work"))
    }

    /**
     * With the token: a highlight and its note from the text view, a tag from the reader and the
     * library filtered by it, and today's review answered.
     */
    @Test fun highlightsTagsFiltersAndReviews() {
        connectWithToken()

        // Today's review shows the seeded month-old highlight; it opens its article, then "Remembered" answers it.
        waitFor(hasText("four centimetres", substring = true))
        compose.onNodeWithTag("entries").performScrollToNode(hasTestTag("review"))
        // The card's link by its click action, wherever it sits on a smaller screen.
        val reader = hasContentDescription("Show the page").or(hasContentDescription("Show as text, to highlight"))
        val card = hasClickAction().and(hasText("four centimetres", substring = true))
        compose.onNode(card).performSemanticsAction(SemanticsActions.OnClick)
        // A slow emulator can drop the first click while the library is still settling.
        runCatching { waitFor(reader, timeout = 20_000) }.onFailure {
            if (compose.onAllNodes(card).fetchSemanticsNodes().isNotEmpty()) compose.onNode(card).performSemanticsAction(SemanticsActions.OnClick)
            waitFor(reader, timeout = 40_000)
        }
        compose.onNodeWithContentDescription("Back").performClick()
        waitFor(hasContentDescription("Remembered"))
        compose.onNodeWithContentDescription("Remembered").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("four centimetres", substring = true).fetchSemanticsNodes().isEmpty() }
        // The answer reaches the instance: sent at once, or kept and sent with the next sync when the
        // connection dropped.
        val graph = InstrumentationRegistry.getInstrumentation().targetContext.wallaby.graph!!
        compose.waitUntil(30_000) { runBlocking { graph.library.sync(); graph.api.review() }.reviewed >= 1 }

        // A highlight with a note, from the text view.
        compose.onNodeWithText("How tides work").performClick()
        waitFor(hasContentDescription("Show as text, to highlight"))
        compose.onNodeWithContentDescription("Show as text, to highlight").performClick()
        // Paragraphs are read-only text fields: they can be selected, not edited.
        val paragraph = SemanticsMatcher.keyIsDefined(SemanticsActions.SetSelection).and(hasText("The moon pulls on the oceans", substring = true))
        waitFor(paragraph)
        compose.onNode(paragraph).performTextInputSelection(TextRange(0, "The moon pulls on the oceans".length))
        waitFor(hasTestTag("highlight"))
        compose.onNodeWithTag("highlight").performClick()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Highlights").performClick()
        waitFor(hasContentDescription("Add a note"))
        compose.onNodeWithContentDescription("Add a note").performClick()
        compose.onNodeWithTag("note-field").performTextInput("Remember the tides on Android")
        compose.onNodeWithText("Save").performClick()
        waitFor(hasText("Remember the tides on Android"))
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)

        // A tag from the reader's menu.
        waitFor(hasContentDescription("More"))
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithText("Add tags").performClick()
        compose.onNodeWithTag("tag-field").performTextInput("tides,")
        compose.onNodeWithTag("save-tags").performClick()
        compose.onNodeWithContentDescription("Back").performClick()

        // The library filtered by it shows only that article.
        waitFor(hasContentDescription("Filter by tag"))
        compose.onNodeWithContentDescription("Filter by tag").performClick()
        // The sheet's row, not the article card that shows the tag too.
        val choice = hasText("#tides").and(hasTestTag("entry").not())
        // The library may still be settling after the reader (Continue reading comes into view): open again if missed.
        runCatching { waitFor(choice, timeout = 10_000) }.onFailure {
            compose.onNodeWithContentDescription("Filter by tag").performClick()
            waitFor(choice)
        }
        compose.onNode(choice).performClick()
        waitFor(hasContentDescription("Filtered by #tides"))
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Why bees dance").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("How tides work").assertExists()
    }

    /** The Continue listening widget's button starts the queue through the playback service, and pauses it. */
    @Test fun widgetPlaysAndPausesTheQueue() {
        connectWithToken()
        waitFor(hasText("Why bees dance"))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val graph = context.wallaby.graph!!
        runBlocking {
            val entry = graph.library.entries(LibraryView.Unread).items.first { it.title == "Why bees dance" }
            graph.library.enqueue(entry)
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync { graph.widgetFeed.refresh() }
        compose.waitUntil(10_000) { ListenWidgetUpdates.widget.value.canPlay }
        val upNext = ListenWidgetUpdates.widget.value.title

        runBlocking { ListenWidgetUpdates.toggle(context) }
        compose.waitUntil(90_000) { graph.listen.state.narration.status == NarrationStatus.Playing }
        assertEquals(upNext, graph.listen.state.track?.title)
        compose.waitUntil(10_000) { ListenWidgetUpdates.widget.value.playing }

        // The media session behind the notification and lock screen plays the same.
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        val controller = MediaController.Builder(context, token).buildAsync().get(20, TimeUnit.SECONDS)
        try {
            var session: Pair<Boolean, String?>? = null
            InstrumentationRegistry.getInstrumentation().runOnMainSync { session = controller.playWhenReady to controller.mediaMetadata.title?.toString() }
            assertEquals(true to upNext, session)

            // Highlight sentence, as the notification, lock screen and car offer it, keeps what is being read.
            var offered = false
            InstrumentationRegistry.getInstrumentation().runOnMainSync { offered = controller.mediaButtonPreferences.any { it.sessionCommand == PlaybackService.HIGHLIGHT } }
            assertTrue("the session offers Highlight sentence", offered)
            compose.waitUntil(30_000) { graph.listen.state.narration.sentence != null }
            val reading = graph.listen.state.narration
            val pending = arrayOfNulls<com.google.common.util.concurrent.ListenableFuture<SessionResult>>(1)
            InstrumentationRegistry.getInstrumentation().runOnMainSync { pending[0] = controller.sendCustomCommand(PlaybackService.HIGHLIGHT, Bundle.EMPTY) }
            val result = pending[0]!!.get(30, TimeUnit.SECONDS)
            assertEquals(SessionResult.RESULT_SUCCESS, result.resultCode)
            val highlightId = result.extras.getString(PlaybackService.HIGHLIGHT_ID)
            val entryId = (graph.listen.state.track as Track.Article).entryId
            val saved = runBlocking { graph.api.annotations(entryId) }.first { it.id == highlightId }
            assertTrue("“${saved.quote}” is from paragraph ${reading.paragraph}", saved.quote.isNotBlank() && reading.text.contains(saved.quote))
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { controller.release() }
        }

        runBlocking { ListenWidgetUpdates.toggle(context) }
        compose.waitUntil(10_000) { graph.listen.state.narration.status == NarrationStatus.Paused && !ListenWidgetUpdates.widget.value.playing }
        InstrumentationRegistry.getInstrumentation().runOnMainSync { graph.listen.stop() }
    }

    /** The launcher shortcuts, and Save to Wallaby on text selected in another app. */
    @Test fun shortcutsAndSelectedTextSaveAndOpen() {
        connectWithToken()
        waitFor(hasText("Why bees dance"))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val shortcuts = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_MANIFEST).map { it.id }.toSet()
        assertEquals(setOf("listen", "queue", "briefing", "save-copied", "passage"), shortcuts)

        // The queue shortcut opens the queue over the library.
        scenario!!.onActivity { it.startActivity(Intent(MainActivity.ACTION_QUEUE).setClass(it, MainActivity::class.java)) }
        waitFor(hasTestTag("queue-screen"))

        // Selected text with a link in it: offered Save to Wallaby, which saves the link.
        val selecting = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")
        assertTrue(context.packageManager.queryIntentActivities(selecting, 0).any { it.activityInfo.name == ShareActivity::class.java.name })
        val url = runBlocking { context.wallaby.graph!!.library.entries(LibraryView.Unread).items.first { it.title == "Why bees dance" }.url }
        val share = ActivityScenario.launch<ShareActivity>(Intent(selecting).setClass(context, ShareActivity::class.java).putExtra(Intent.EXTRA_PROCESS_TEXT, "Worth reading: $url, really"))
        try {
            // The card closes itself a few seconds after a save, and only then (a problem stays on
            // screen). Step the test's frame clock meanwhile, which runs the card's composition.
            val deadline = System.currentTimeMillis() + 30_000
            while (share.state != Lifecycle.State.DESTROYED && System.currentTimeMillis() < deadline) {
                compose.mainClock.advanceTimeByFrame()
                Thread.sleep(50)
            }
            assertEquals("the card saved the link and closed itself", Lifecycle.State.DESTROYED, share.state)
            // Already saved: it is still the same article.
            assertEquals("Why bees dance", runBlocking { context.wallaby.graph!!.api.savedEntry(url) }?.title)
        } finally {
            share.close()
        }
    }

    /** Oldest first, and a reading-time filter that finds nothing long among the short seeded articles. */
    @Test fun ordersTheLibraryAndFiltersItByReadingTime() {
        connectWithToken()
        waitFor(hasText("A short history of bread"))
        fun top(title: String) = compose.onNodeWithText(title).getUnclippedBoundsInRoot().top
        assertTrue("newest first", top("How tides work") < top("A short history of bread"))
        try {
            compose.onNode(hasContentDescription("Order: Newest first")).performClick()
            compose.onNodeWithText("Oldest first").performClick()
            waitFor(hasContentDescription("Order: Oldest first"))
            compose.waitUntil(30_000) { runCatching { top("A short history of bread") < top("How tides work") }.getOrDefault(false) }

            compose.onNodeWithText("Longer").performClick()
            waitFor(hasText("Show every length"))
            compose.onNodeWithText("Show every length").performClick()
            waitFor(hasText("How tides work"))
        } finally {
            // The other tests expect the newest first.
            InstrumentationRegistry.getInstrumentation().targetContext.getSharedPreferences("library", android.content.Context.MODE_PRIVATE).edit().clear().commit()
        }
    }

    /** An article read halfway on another device shows under Continue reading and opens where it was left. */
    @Test fun continuesAnArticleReadElsewhere() {
        connectWithToken()
        waitFor(hasText("A short history of bread"))
        val graph = InstrumentationRegistry.getInstrumentation().targetContext.wallaby.graph!!
        val bread = runBlocking { graph.api.entries(LibraryView.Unread) }.items.first { it.title == "A short history of bread" }
        // Read halfway on the web: the instance has the progress, the phone doesn't yet.
        runBlocking { graph.api.progress(bread.id, fraction = 0.5) }
        compose.onNodeWithTag("entries").performTouchInput { swipeDown() }
        val row = hasContentDescription("Continue A short history of bread, 50 percent read")
        waitFor(row)
        // It comes into view at the top of the list, rather than just above it.
        compose.waitForIdle()
        compose.onNode(row).assertIsDisplayed().performClick()
        waitFor(hasTestTag("reader-${bread.id}"))
    }

    /** Archive and next: the article goes to the archive and the next one in the list opens in its place. */
    @Test fun archivesAndGoesOnToTheNextArticle() {
        connectWithToken()
        waitFor(hasText("A short history of bread"))
        val graph = InstrumentationRegistry.getInstrumentation().targetContext.wallaby.graph!!
        val listed = runBlocking { graph.api.entries(LibraryView.Unread) }.items
        val bees = listed.first { it.title == "Why bees dance" }
        val bread = listed.first { it.title == "A short history of bread" }
        try {
            compose.onNodeWithText("Why bees dance").performClick()
            waitFor(hasTestTag("reader-${bees.id}"))
            waitFor(hasContentDescription("More"))
            compose.onNodeWithContentDescription("More").performClick()
            compose.onNodeWithText("Archive and next").performClick()
            waitFor(hasTestTag("reader-${bread.id}"))
            assertTrue(runBlocking { graph.api.entry(bees.id) }.archived)
            // Back goes to the library, which no longer lists the archived article.
            compose.onNodeWithContentDescription("Back").performClick()
            waitFor(hasText("A short history of bread"))
            assertEquals(0, compose.onAllNodesWithText("Why bees dance").fetchSemanticsNodes().size)
        } finally {
            // The other tests read it from the unread list.
            runBlocking { graph.api.update(bees.id, archived = false) }
        }
    }

    /**
     * The hourly background check finds today's briefing, skipped on this instance without Studio, and
     * says why in a notification: once for that briefing, and not at all with Notify me off.
     */
    @Test fun notifiesWhyThereIsNoBriefingToday() {
        connectWithToken()
        waitFor(hasText("How tides work"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val graph = context.wallaby.graph!!
        val briefing = runBlocking { graph.api.latestBriefing() }
        assumeTrue("The seeded briefing is for the device's today", briefing?.date == LocalDate.now().toString())
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val seen = context.getSharedPreferences("briefing", Context.MODE_PRIVATE)
        val manager = context.getSystemService(NotificationManager::class.java)
        fun check(): Notification? {
            manager.cancelAll()
            runBlocking { TestListenableWorkerBuilder<BriefingWorker>(context).build().doWork() }
            return manager.activeNotifications.firstOrNull { it.notification.channelId == BackgroundWork.CHANNEL }?.notification
        }
        // The app's own hourly check may run at any moment; stop it, so only the test's runs count.
        WorkManager.getInstance(context).cancelAllWork().result.get(10, TimeUnit.SECONDS)
        try {
            seen.edit().clear().commit()
            BackgroundWork.setNotifyBriefing(context, false)
            assertNull("Notify me is off", check())
            BackgroundWork.setNotifyBriefing(context, true)
            val posted = check()
            assertNotNull("The briefing is announced", posted)
            assertEquals("No briefing today", posted!!.extras.getString(Notification.EXTRA_TITLE))
            assertEquals("Studio isn’t set up on your Wallaby instance.", posted.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
            assertNull("Each briefing is announced once", check())
        } finally {
            manager.cancelAll()
            seen.edit().clear().commit()
        }
    }

    /** Long-press, select several, archive them together, and undo it all. */
    @Test fun archivesSeveralArticlesAtOnceAndUndoesIt() {
        connectWithToken()
        waitFor(hasText("A short history of bread"))
        val graph = InstrumentationRegistry.getInstrumentation().targetContext.wallaby.graph!!
        val titles = listOf("How tides work", "Why bees dance", "A short history of bread")
        val ids = runBlocking { graph.api.entries(LibraryView.Unread) }.items.filter { it.title in titles }.map { it.id }
        assertEquals(3, ids.size)
        fun archived() = runBlocking { ids.map { graph.api.entry(it).archived } }
        try {
            compose.onNodeWithText(titles[0]).performTouchInput { longClick() }
            waitFor(hasText("Select several"))
            compose.onNodeWithText("Select several").performClick()
            waitFor(hasText("1 selected"))
            compose.onNodeWithText(titles[1]).performClick()
            compose.onNodeWithText(titles[2]).performClick()
            waitFor(hasText("3 selected"))
            compose.onNodeWithTag("select-archive").performClick()
            waitFor(hasText("Archived 3 articles"))
            assertEquals(listOf(true, true, true), archived())
            assertEquals(0, compose.onAllNodesWithText(titles[1]).fetchSemanticsNodes().size)
            compose.onNodeWithText("Undo").performClick()
            compose.waitUntil(30_000) { archived().none { it } }
            waitFor(hasText(titles[1]))
        } finally {
            runBlocking { ids.forEach { graph.api.update(it, archived = false) } }
        }
    }

    /** A footnote link moves within the reader, not to the browser, and reading it doesn't finish the article. */
    @Test fun followsAFootnoteInsideTheReaderWithoutFinishingTheArticle() {
        val filler = (1..40).joinToString("") { "<p>Paragraph $it about how a swarm chooses a new home, one scout at a time.</p>" }
        val link = (1..8).joinToString(" ") { "Scouts dance for the sites they found; read the note." }
        val id = saveArticle("Footnoted swarm", "<p><a href=\"#fn1\">$link</a></p>$filler<ol><li id=\"fn1\">Seeley, Honeybee Democracy.</li></ol>")
        connectWithToken()
        waitFor(hasText("Footnoted swarm"))
        compose.onNodeWithText("Footnoted swarm").performClick()
        waitFor(hasContentDescription("Show as text, to highlight"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val device = UiDevice.getInstance(instrumentation)
        Thread.sleep(3_000)
        // Read the live view instead of an accessibility node that can disappear after page load.
        val bounds = android.graphics.Rect()
        compose.waitUntil(30_000) {
            var ready = false
            scenario!!.onActivity {
                val webView = webViewIn(it.window.decorView)
                ready = webView != null && webView.progress == 100 && webView.isShown &&
                    webView.getGlobalVisibleRect(bounds)
            }
            ready
        }
        val note = device.wait(Until.findObject(By.textContains("Scouts dance for the sites they found")), 30_000)
        assertNotNull("the footnote link", note)
        val noteBounds = note!!.visibleBounds
        assertTrue("the footnote link is inside the reader", bounds.contains(noteBounds.centerX(), noteBounds.centerY()))
        device.click(noteBounds.centerX(), noteBounds.centerY())
        // Moved down to the note, in the app.
        var scrolled = 0
        compose.waitUntil(10_000) { scenario!!.onActivity { scrolled = webViewIn(it.window.decorView)?.scrollY ?: 0 }; scrolled > 0 }
        Thread.sleep(6_000)
        assertEquals(instrumentation.targetContext.packageName, device.currentPackageName)
        // Leaving saves the place; the note's place is not it.
        device.pressBack()
        waitFor(hasText("Why bees dance"))
        val progress = runBlocking { WallabyApi(Connection(address!!, arguments.getString("wallabyToken")!!)).entry(id).readingProgress }
        assertTrue("not finished by the footnote: $progress", progress < 0.5)
    }

    private fun webViewIn(view: android.view.View): android.webkit.WebView? = when (view) {
        is android.webkit.WebView -> view
        is android.view.ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webViewIn(view.getChildAt(it)) }
        else -> null
    }

    /** A link shared with no connection waits on the phone, then reaches the library once back online. */
    @Test fun keepsALinkSharedOfflineAndSendsItLater() {
        connectWithToken()
        waitFor(hasText("Why bees dance"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val device = UiDevice.getInstance(instrumentation)
        val graph = context.wallaby.graph!!
        val url = "https://unreachable.example/on-the-train"
        device.executeShellCommand("cmd connectivity airplane-mode enable")
        try {
            compose.waitUntil(30_000) { runBlocking { runCatching { graph.api.entries(LibraryView.Unread) }.isFailure } }
            val share = ActivityScenario.launch<ShareActivity>(Intent(Intent.ACTION_SEND).setType("text/plain").setClass(context, ShareActivity::class.java).putExtra(Intent.EXTRA_TEXT, "Read later $url"))
            try {
                // Kept on the phone, the card says so and closes itself; the link waits to be sent.
                val deadline = System.currentTimeMillis() + 30_000
                while (share.state != Lifecycle.State.DESTROYED && System.currentTimeMillis() < deadline) {
                    compose.mainClock.advanceTimeByFrame()
                    Thread.sleep(50)
                }
                assertEquals(Lifecycle.State.DESTROYED, share.state)
            } finally {
                share.close()
            }
            assertEquals(listOf(url), graph.library.waitingLinks())
        } finally {
            device.executeShellCommand("cmd connectivity airplane-mode disable")
        }
        // Back online, it is sent (by the background job, or here by the next sync) and listed.
        compose.waitUntil(60_000) { runBlocking { runCatching { graph.library.sync(); graph.api.savedEntry(url) != null }.getOrDefault(false) } }
        assertTrue(graph.library.waitingLinks().isEmpty())
    }

    /** A page photographed from a paper book: its text read on the phone, added to the book as a highlight. */
    @Test fun addsAPassageFromAPhotographedPage() {
        connectWithToken()
        waitFor(hasText("Why bees dance"))
        // A page as the camera might see it: dark text on paper, a word broken across lines.
        val page = android.graphics.Bitmap.createBitmap(1200, 500, android.graphics.Bitmap.Config.ARGB_8888)
        android.graphics.Canvas(page).apply {
            drawColor(android.graphics.Color.rgb(250, 246, 236))
            val ink = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color = android.graphics.Color.rgb(30, 30, 30); textSize = 56f; typeface = android.graphics.Typeface.SERIF }
            listOf("The sea has always chal-", "lenged the minds and", "imaginations of men.").forEachIndexed { line, text -> drawText(text, 60f, 140f + line * 110f, ink) }
        }
        val read = runBlocking { com.vibewatch.wallaby.scan.TextScan.read(page) }
        assertTrue("read “$read”", read.contains("sea has always") && read.contains("imaginations of men"))

        // The launcher shortcut opens the form; the recognized text goes in, then the book's name.
        scenario!!.onActivity { it.startActivity(Intent(MainActivity.ACTION_PASSAGE).setClass(it, MainActivity::class.java)) }
        waitFor(hasTestTag("passage-screen"))
        compose.onNodeWithTag("passage").performTextInput(read)
        compose.onNodeWithTag("book-title").performTextInput("The Sea Around Us")
        compose.onNodeWithText("Add passage").performScrollTo().performClick()
        val api = InstrumentationRegistry.getInstrumentation().targetContext.wallaby.graph!!.api
        compose.waitUntil(30_000) { runBlocking { api.books() }.any { it.title == "The Sea Around Us" && it.passages == 1 } }
        val book = runBlocking { api.books() }.first { it.title == "The Sea Around Us" }
        val highlight = runBlocking { api.annotations(book.id) }.single()
        assertTrue("joined “${highlight.quote}”", highlight.quote.contains("challenged the minds and imaginations of men"))
        // The book opens in the reader in place of the form.
        waitFor(hasContentDescription("Show the page").or(hasContentDescription("Show as text, to highlight")))
        assertEquals(0, compose.onAllNodes(hasTestTag("passage-screen")).fetchSemanticsNodes().size)
    }

    /** The app lock hides the library on coming back, and the phone's screen lock opens it. */
    @Test fun appLockAsksForTheScreenLock() {
        connectWithToken()
        waitFor(hasText("Why bees dance"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val device = UiDevice.getInstance(instrumentation)
        val lock = context.wallaby.appLock
        device.executeShellCommand("locksettings set-pin 1357")
        try {
            assertTrue("a screen lock is set", AppLocks.available(context))
            instrumentation.runOnMainSync { lock.set(true, 0); AppLocks.save(context, lock) }
            scenario!!.moveToState(Lifecycle.State.CREATED)
            scenario!!.moveToState(Lifecycle.State.RESUMED)
            assertTrue("locked on coming back", lock.locked)
            // The system asks for the PIN at once, over the locked screen; the library isn't shown.
            val otherApp = By.focused(true).pkg(java.util.regex.Pattern.compile("^(?!${context.packageName}$|android$).*"))
            var asked = false
            for (attempt in 0 until 3) {
                dismissNotResponding(device)
                asked = device.wait(Until.hasObject(otherApp), 10_000) == true
                if (asked && !device.hasObject(By.textContains("isn't responding"))) break
            }
            val shown = device.findObjects(By.textContains("")).mapNotNull { it.text }.filter { it.isNotBlank() }
            assertTrue("the system asks for the screen lock; the screen shows: $shown", asked)
            assertFalse("the library is hidden: $shown", "Why bees dance" in shown)
            device.executeShellCommand("input text 1357")
            device.executeShellCommand("input keyevent 66")
            assertTrue("unlocked", device.wait(Until.hasObject(By.text("Why bees dance")), 20_000))
            assertFalse(lock.locked)
        } finally {
            instrumentation.runOnMainSync { lock.set(false); AppLocks.save(context, lock) }
            device.executeShellCommand("locksettings clear --old 1357")
        }
    }

    /**
     * Each test starts from the seeded library, whatever ran before: the three articles unread and not
     * started (else Continue reading fills up and pushes the list down), and no article saved since.
     * Highlights, tags, the queue and books are kept; the gate checks them at the end.
     */
    private fun startFromTheSeededLibrary() = runBlocking {
        val api = WallabyApi(Connection(address!!, arguments.getString("wallabyToken")!!))
        val seeded = setOf("How tides work", "Why bees dance", "A short history of bread")
        for (entry in api.entries(LibraryView.All, perPage = 100).items) {
            when {
                entry.title in seeded -> {
                    if (entry.archived) api.update(entry.id, archived = false)
                    if (entry.readingProgress > 0) api.progress(entry.id, fraction = 0.0)
                }
                // Saved by a test; books (with their passages) are kept.
                !entry.archived && !entry.url.startsWith("https://book.wallaby.invalid/") -> api.delete(entry.id)
            }
        }
    }

    /** Saves an article with the given HTML as its content, as a browser companion would; returns its id. */
    private fun saveArticle(title: String, html: String): String {
        val connection = java.net.URL("$address/api/entries").openConnection() as java.net.HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Authorization", "Bearer ${arguments.getString("wallabyToken")}")
        connection.setRequestProperty("Content-Type", "application/json")
        val body = org.json.JSONObject().put("url", "https://footnotes.example/${java.util.UUID.randomUUID()}").put("title", title).put("content", html)
        connection.outputStream.use { it.write(body.toString().toByteArray()) }
        assertTrue("saved (${connection.responseCode})", connection.responseCode in 200..201)
        return org.json.JSONObject(connection.inputStream.bufferedReader().readText()).getString("id")
    }

    /** A slow CI emulator can show "… isn't responding" for the launcher; it is not the app's: wait it out. */
    private fun dismissNotResponding(device: UiDevice) {
        repeat(3) {
            if (!device.hasObject(By.textContains("isn't responding"))) return
            device.findObject(By.text("Wait"))?.click()
            device.waitForIdle(2_000)
        }
    }

    private fun connectWithToken() {
        compose.onNodeWithText("API token").performClick()
        compose.onNodeWithTag("token").performTextInput(arguments.getString("wallabyToken")!!)
        compose.onNodeWithTag("token").performImeAction()
        waitFor(hasTestTag("intro-skip"))
        compose.onNodeWithTag("intro-skip").performClick()
    }

    private fun waitFor(matcher: SemanticsMatcher, timeout: Long = 30_000) {
        // A slow emulator can keep Compose busy past Espresso's idle timeout, and an activity taking a
        // new intent has no screen for a moment: keep polling through both.
        compose.waitUntil(timeout) {
            try {
                compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
            } catch (_: ComposeNotIdleException) {
                false
            } catch (error: IllegalStateException) {
                if (error.message?.startsWith("No compose hierarchies found") != true) throw error
                false
            }
        }
    }
}
