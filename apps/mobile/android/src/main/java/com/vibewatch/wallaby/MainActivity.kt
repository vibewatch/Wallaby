package com.vibewatch.wallaby

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.connectionLink
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.playback.PlaybackConnection
import androidx.core.content.edit
import com.vibewatch.wallaby.ui.ConnectScreen
import com.vibewatch.wallaby.ui.IntroScreen
import com.vibewatch.wallaby.ui.LibraryScreen
import com.vibewatch.wallaby.ui.LibraryViewModel
import com.vibewatch.wallaby.ui.MiniPlayer
import com.vibewatch.wallaby.ui.QueueScreen
import com.vibewatch.wallaby.ui.ReaderScreen
import com.vibewatch.wallaby.ui.SettingsScreen
import com.vibewatch.wallaby.ui.FeedsScreen
import com.vibewatch.wallaby.ui.WallabyTheme
import kotlinx.coroutines.launch
import java.net.URI

class MainActivity : ComponentActivity() {
    // A connection link waiting for the reader to confirm it.
    private val pendingLink = mutableStateOf<Connection?>(null)
    private val linkError = mutableStateOf<String?>(null)
    // An article to open straight away, such as one just saved from the share sheet or a cited source.
    private val requestedEntry = mutableStateOf<String?>(null)
    private val introSeen by lazy { mutableStateOf(getSharedPreferences("intro", MODE_PRIVATE).getBoolean("seen", false)) }

    /** Leaving the app: the queue may have changed, so the widget catches up. */
    override fun onStop() {
        super.onStop()
        wallaby.graph?.widgetFeed?.refresh()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // After a rotation the activity is recreated with the same intent; it was already handled.
        if (savedInstanceState == null) handle(intent)
        setContent {
            WallabyTheme {
                Surface {
                    val graph by wallaby.graphs.collectAsState()
                    val rejected by wallaby.rejected.collectAsState()
                    pendingLink.value?.let { candidate -> ConfirmConnection(candidate, graph?.connection) }
                    val current = graph
                    if (current == null) {
                        ConnectScreen(
                            notice = linkError.value ?: rejected?.let { REJECTED },
                            initialAddress = rejected.orEmpty(),
                            onConnected = { linkError.value = null; wallaby.connect(it) },
                        )
                    } else if (!introSeen.value) {
                        IntroScreen(onDone = {
                            getSharedPreferences("intro", MODE_PRIVATE).edit { putBoolean("seen", true) }
                            introSeen.value = true
                        })
                    } else {
                        App(current)
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        intent ?: return
        intent.getStringExtra(EXTRA_ENTRY)?.takeIf { it.isNotBlank() }?.let { requestedEntry.value = it }
        if (intent.getBooleanExtra(EXTRA_BRIEFING, false)) playBriefing()
        if (intent.action == android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) playSearch(intent.getStringExtra(android.app.SearchManager.QUERY).orEmpty())
        // A wallaby://connect link from the QR code in Wallaby's settings connects without typing the token.
        // Any web page can open such a link, so it only connects once the reader confirms the instance.
        val data = intent.data ?: return
        val link = runCatching { connectionLink(data.toString()) }.getOrNull() ?: return
        pendingLink.value = Connection(link.address, link.token)
    }

    /** Opened from the briefing notification: start today's briefing. */
    private fun playBriefing() {
        val graph = wallaby.graph ?: return
        lifecycleScope.launch {
            val briefing = runCatching { graph.library.latestBriefing() }.getOrNull()
            val artifact = briefing?.artifactId?.takeIf { briefing.status == "ready" } ?: return@launch
            PlaybackConnection.ensure(this@MainActivity)
            graph.listen.play(Track.Overview(artifact, "Today’s briefing"))
        }
    }

    /** "Play … on Wallaby" from the assistant: the best matching article, or the queue when nothing was named. */
    private fun playSearch(query: String) {
        val graph = wallaby.graph ?: return
        lifecycleScope.launch {
            PlaybackConnection.ensure(this@MainActivity)
            if (query.isBlank()) { graph.listen.playQueue(); return@launch }
            val entry = runCatching { graph.library.entries(com.vibewatch.wallaby.core.api.LibraryView.All, query).items.firstOrNull() }.getOrNull()
            if (entry == null) { Toast.makeText(this@MainActivity, "Nothing saved matches “$query”.", Toast.LENGTH_LONG).show(); return@launch }
            graph.listen.play(Track.Article(entry.id, entry.displayTitle, entry.domain, entry.previewImage, entry.listenParagraph))
        }
    }

    @Composable
    private fun ConfirmConnection(candidate: Connection, current: Connection?) {
        val host = URI(candidate.baseUrl).host
        AlertDialog(
            onDismissRequest = { pendingLink.value = null },
            title = { Text("Connect to $host?") },
            text = {
                val replaces = current?.let { if (it.baseUrl == candidate.baseUrl) " It replaces this phone's current token for it." else " It replaces your connection to ${URI(it.baseUrl).host}." }.orEmpty()
                Text("This link connects Wallaby to $host with a new API token.$replaces Continue only if you created it in your own Wallaby's settings.")
            },
            confirmButton = {
                TextButton(onClick = {
                    pendingLink.value = null
                    lifecycleScope.launch {
                        runCatching { WallabyApi(candidate).verify() }
                            .onSuccess { linkError.value = null; wallaby.connect(candidate) }
                            .onFailure { problem ->
                                if (current == null) linkError.value = problem.message
                                else Toast.makeText(this@MainActivity, problem.message ?: "Could not connect.", Toast.LENGTH_LONG).show()
                            }
                    }
                }) { Text("Connect") }
            },
            dismissButton = { TextButton(onClick = { pendingLink.value = null }) { Text("Cancel") } },
        )
    }

    @Composable
    private fun App(graph: AppGraph) {
        // Keyed by the whole connection, so reconnecting with a new token never reuses the old list.
        val key = "${graph.connection.baseUrl} ${graph.connection.token.hashCode()}"
        val model = viewModel<LibraryViewModel>(key = key, factory = factory { LibraryViewModel(graph.library) }).library
        // The open screens, most recent last: "queue", "settings", or "entry:<id>[:<paragraph>]".
        var stack by rememberSaveable(key) { mutableStateOf(listOf<String>()) }
        requestedEntry.value?.let { stack = stack + "entry:$it"; requestedEntry.value = null }
        fun push(route: String) { stack = stack + route }
        fun pop() { stack = stack.dropLast(1) }
        val listen by graph.listen.states.collectAsState()
        val playing = listen.track != null && listen.narration.status != NarrationStatus.Idle
        val top = stack.lastOrNull()
        val readingTrack = top != null && top.startsWith("entry:") && (listen.track as? Track.Article)?.entryId == top.split(":")[1]
        val showMini = playing && !readingTrack
        val inset = if (showMini) 76.dp else 0.dp

        Box(Modifier.fillMaxSize()) {
            if (stack.isNotEmpty()) BackHandler { pop() }
            when {
                top == null -> LibraryScreen(
                    model = model,
                    graph = graph,
                    onOpen = { push("entry:${it.id}") },
                    onOpenEntry = { id, paragraph -> push("entry:$id" + (paragraph?.let { ":$it" } ?: "")) },
                    onQueue = { push("queue") },
                    onSettings = { push("settings") },
                    onDisconnect = { wallaby.disconnect() },
                    bottomInset = inset,
                )
                top == "queue" -> QueueScreen(graph, onBack = ::pop, bottomInset = inset)
                top == "settings" -> SettingsScreen(graph, onBack = ::pop, onFeeds = { push("feeds") }, bottomInset = inset)
                top == "feeds" -> FeedsScreen(graph, onBack = ::pop, bottomInset = inset)
                top.startsWith("entry:") -> {
                    val parts = top.split(":")
                    androidx.compose.runtime.key(top) {
                        ReaderScreen(
                            entryId = parts[1],
                            graph = graph,
                            onBack = ::pop,
                            onChanged = model::replace,
                            onDeleted = { model.remove(it); pop() },
                            onOpenEntry = { id, paragraph -> push("entry:$id" + (paragraph?.let { ":$it" } ?: "")) },
                            startParagraph = parts.getOrNull(2)?.toIntOrNull(),
                        )
                    }
                }
            }
            if (showMini) {
                MiniPlayer(
                    state = listen,
                    session = graph.listen,
                    onOpen = {
                        when (val track = listen.track) {
                            is Track.Article -> push("entry:${track.entryId}")
                            else -> if (top != "queue") push("queue")
                        }
                    },
                    modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding(),
                )
            }
        }
    }

    companion object {
        /** The id of an article to open in the reader on launch. */
        const val EXTRA_ENTRY = "com.vibewatch.wallaby.ENTRY"
        /** Set by the briefing notification, to play today's briefing. */
        const val EXTRA_BRIEFING = "com.vibewatch.wallaby.BRIEFING"
    }
}

private const val REJECTED = "Your API token was rejected or revoked. Connect again with a new token from Settings."

private inline fun <reified T : ViewModel> factory(crossinline create: () -> T) = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <V : ViewModel> create(modelClass: Class<V>): V = create() as V
}
