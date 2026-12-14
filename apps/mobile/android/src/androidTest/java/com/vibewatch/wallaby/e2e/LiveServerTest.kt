package com.vibewatch.wallaby.e2e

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
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.text.TextRange
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vibewatch.wallaby.MainActivity
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.playback.PlaybackService
import com.vibewatch.wallaby.widget.ListenWidgetUpdates
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.rules.RuleChain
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

    @get:Rule val rules: RuleChain = RuleChain.outerRule(compose).around(dumpOnFailure)

    private val arguments = InstrumentationRegistry.getArguments()
    private val address: String? = arguments.getString("wallabyUrl")
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before fun freshInstall() {
        assumeTrue("No test instance: pass -e wallabyUrl, wallabyToken, wallabyUsername, and wallabyPassword", address != null)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        InstrumentationRegistry.getInstrumentation().runOnMainSync { context.wallaby.disconnect() }
        context.getSharedPreferences("intro", Context.MODE_PRIVATE).edit().clear().commit()
        scenario = ActivityScenario.launch(MainActivity::class.java)
        waitFor(hasTestTag("address"))
        compose.onNodeWithTag("address").performTextInput(address!!)
    }

    @After fun close() {
        scenario?.close()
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
        waitFor(choice)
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
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { controller.release() }
        }

        runBlocking { ListenWidgetUpdates.toggle(context) }
        compose.waitUntil(10_000) { graph.listen.state.narration.status == NarrationStatus.Paused && !ListenWidgetUpdates.widget.value.playing }
        InstrumentationRegistry.getInstrumentation().runOnMainSync { graph.listen.stop() }
    }

    private fun connectWithToken() {
        compose.onNodeWithText("API token").performClick()
        compose.onNodeWithTag("token").performTextInput(arguments.getString("wallabyToken")!!)
        compose.onNodeWithTag("token").performImeAction()
        waitFor(hasTestTag("intro-skip"))
        compose.onNodeWithTag("intro-skip").performClick()
    }

    private fun waitFor(matcher: SemanticsMatcher, timeout: Long = 30_000) {
        // A slow emulator can keep Compose busy past Espresso's idle timeout: keep polling through it.
        compose.waitUntil(timeout) {
            try {
                compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
            } catch (_: ComposeNotIdleException) {
                false
            }
        }
    }
}
