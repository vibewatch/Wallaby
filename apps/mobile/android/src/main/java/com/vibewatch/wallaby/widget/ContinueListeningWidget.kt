package com.vibewatch.wallaby.widget

import com.vibewatch.wallaby.core.diagnostics.loggingExceptions
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.ImageProvider
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.LinearProgressIndicator
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.components.CircleIconButton
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.vibewatch.wallaby.MainActivity
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.widget.ListenWidget
import com.vibewatch.wallaby.core.widget.ListenWidgets
import com.vibewatch.wallaby.playback.PlaybackConnection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The Continue listening widget: what plays next and how far it was heard, a play and pause
 * button driving the same session as the notification and lock screen, what is left in the
 * queue, and today's briefing. It shows what the app keeps offline and sends no requests.
 */
class ContinueListeningWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        ListenWidgetUpdates.load(context)
        provideContent {
            val widget by ListenWidgetUpdates.widget.collectAsState()
            GlanceTheme { ContinueListening(widget) }
        }
    }
}

class ContinueListeningReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = ContinueListeningWidget()
}

/** The widget's button. */
class TogglePlayback : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) = ListenWidgetUpdates.toggle(context)
}

/** What every Continue listening widget shows, and pushing changes to them. */
object ListenWidgetUpdates {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + loggingExceptions)
    private val current = MutableStateFlow(ListenWidgets.disconnected)
    val widget: StateFlow<ListenWidget> get() = current

    /** Reads the widget from the connection, for a widget drawn before the app showed one. */
    suspend fun load(context: Context) = withContext(Dispatchers.Main) {
        current.value = context.wallaby.graph?.widgetFeed?.snapshot() ?: ListenWidgets.disconnected
    }

    @Volatile private var pushed = false

    /** Shows [widget] on every Continue listening widget; the same widget again wakes nothing. */
    fun show(context: Context, widget: ListenWidget) {
        if (pushed && current.value == widget) return
        pushed = true
        current.value = widget
        val appContext = context.applicationContext
        scope.launch { runCatching { ContinueListeningWidget().updateAll(appContext) } }
    }

    /** Plays or pauses from the widget, through the playback service like the app's own controls. */
    suspend fun toggle(context: Context) = withContext(Dispatchers.Main) {
        val graph = context.wallaby.graph ?: return@withContext
        PlaybackConnection.ensure(context)
        graph.widgetFeed.toggle()
    }
}

@Composable
internal fun ContinueListening(widget: ListenWidget) {
    val colors = GlanceTheme.colors
    Column(
        modifier = GlanceModifier.fillMaxSize().background(colors.widgetBackground).cornerRadius(20.dp).padding(14.dp)
            .clickable(actionStartActivity<MainActivity>()),
    ) {
        Text("Continue listening", style = TextStyle(color = colors.onSurfaceVariant, fontSize = 12.sp))
        Spacer(GlanceModifier.height(4.dp))
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = GlanceModifier.defaultWeight()) {
                Text(widget.title, maxLines = 2, style = TextStyle(color = colors.onSurface, fontSize = 15.sp, fontWeight = FontWeight.Medium))
                if (widget.detail.isNotBlank()) Text(widget.detail, maxLines = 1, style = TextStyle(color = colors.onSurfaceVariant, fontSize = 12.sp))
            }
            if (widget.canPlay) {
                Spacer(GlanceModifier.width(8.dp))
                CircleIconButton(
                    imageProvider = ImageProvider(if (widget.playing) R.drawable.ic_widget_pause else R.drawable.ic_widget_play),
                    contentDescription = if (widget.playing) "Pause" else "Play",
                    onClick = actionRunCallback<TogglePlayback>(),
                )
            }
        }
        if (widget.progress > 0) {
            Spacer(GlanceModifier.height(6.dp))
            LinearProgressIndicator(progress = widget.progress.toFloat(), modifier = GlanceModifier.fillMaxWidth(), color = colors.primary, backgroundColor = colors.surfaceVariant)
        }
        if (widget.connected) {
            Spacer(GlanceModifier.height(6.dp))
            if (widget.queue.isNotBlank()) Text(widget.queue, maxLines = 1, style = TextStyle(color = colors.onSurfaceVariant, fontSize = 12.sp))
            widget.briefing?.let { Text(it, maxLines = 1, style = TextStyle(color = colors.onSurfaceVariant, fontSize = 12.sp)) }
        }
    }
}
