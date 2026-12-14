package com.vibewatch.wallaby.widget

import androidx.glance.GlanceTheme
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasContentDescriptionEqualTo
import androidx.glance.testing.unit.hasText
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.vibewatch.wallaby.core.widget.ListenWidget
import com.vibewatch.wallaby.core.widget.ListenWidgets
import org.junit.Test
import org.junit.runner.RunWith

/** What the Continue listening widget draws, connected or not. */
@RunWith(AndroidJUnit4::class)
class ContinueListeningWidgetTest {
    @Test fun asksToConnectWithoutAButton() = runGlanceAppWidgetUnitTest {
        provideComposable { GlanceTheme { ContinueListening(ListenWidgets.disconnected) } }
        onNode(hasText("Open Wallaby to connect")).assertExists()
        onNode(hasContentDescriptionEqualTo("Play")).assertDoesNotExist()
    }

    @Test fun showsWhatPlaysTheQueueAndTheBriefing() = runGlanceAppWidgetUnitTest {
        val widget = ListenWidget(
            connected = true, title = "How tides work", detail = "example.com · 25% heard", progress = 0.25, playing = false, canPlay = true,
            queue = "2 more in your queue", briefing = "Today’s briefing is ready · 9 min",
        )
        provideComposable { GlanceTheme { ContinueListening(widget) } }
        onNode(hasText("How tides work")).assertExists()
        onNode(hasText("example.com · 25% heard")).assertExists()
        onNode(hasText("2 more in your queue")).assertExists()
        onNode(hasText("Today’s briefing is ready · 9 min")).assertExists()
        onNode(hasContentDescriptionEqualTo("Play")).assertExists()
    }

    @Test fun offersPauseWhilePlaying() = runGlanceAppWidgetUnitTest {
        provideComposable { GlanceTheme { ContinueListening(ListenWidget(connected = true, title = "Tides", playing = true, canPlay = true, queue = "Nothing else in your queue")) } }
        onNode(hasContentDescriptionEqualTo("Pause")).assertExists()
    }
}
