package com.vibewatch.wallaby

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.Account
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.connectionLink
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.playback.PlaybackConnection
import androidx.core.content.edit
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.vibewatch.wallaby.app.AppLocks
import com.vibewatch.wallaby.ui.ConnectScreen
import com.vibewatch.wallaby.work.SyncWork
import com.vibewatch.wallaby.ui.LockedScreen
import com.vibewatch.wallaby.ui.CopiedLinkOffer
import com.vibewatch.wallaby.ui.CopiedLinks
import com.vibewatch.wallaby.ui.IntroScreen
import com.vibewatch.wallaby.ui.LibraryScreen
import com.vibewatch.wallaby.ui.LibraryViewModel
import com.vibewatch.wallaby.ui.MiniPlayer
import com.vibewatch.wallaby.ui.PassageScreen
import com.vibewatch.wallaby.ui.QueueScreen
import com.vibewatch.wallaby.ui.ReaderScreen
import com.vibewatch.wallaby.ui.SettingsScreen
import com.vibewatch.wallaby.ui.FeedsScreen
import com.vibewatch.wallaby.ui.WallabyTheme
import com.vibewatch.wallaby.data.LibraryOrders
import kotlinx.coroutines.launch
import java.net.URI

class MainActivity : FragmentActivity() {
    // A connection link waiting for the reader to confirm it.
    private val pendingLink = mutableStateOf<Connection?>(null)
    private val linkError = mutableStateOf<String?>(null)
    // A screen to open straight away: an article just saved from the share sheet or a cited source
    // ("entry:<id>"), or the queue from the launcher shortcut ("queue").
    private val requestedRoute = mutableStateOf<String?>(null)
    // The app lock is asking, or waiting to be asked: the library is hidden.
    private val locked = mutableStateOf(false)
    private var prompting = false

    override fun onStart() {
        super.onStart()
        wallaby.visible = true
        locked.value = wallaby.appLock.returned()
        hideFromRecents(wallaby.appLock.enabled)
    }

    override fun onResume() {
        super.onResume()
        if (locked.value && wallaby.graph != null) unlock()
    }

    /** Asks for a fingerprint, face or the screen lock; the library shows once it is given. */
    private fun unlock() {
        if (prompting) return
        prompting = true
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompting = false
                wallaby.appLock.unlocked()
                locked.value = false
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                prompting = false
            }
        })
        prompt.authenticate(BiometricPrompt.PromptInfo.Builder().setTitle(getString(R.string.lock_prompt_title)).setAllowedAuthenticators(AppLocks.AUTHENTICATORS).build())
    }

    /** With the lock on, the recent apps screen shows no picture of what was being read. */
    fun hideFromRecents(hide: Boolean) {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(!hide)
        else if (hide) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
    }

    // A link the reader copied, offered for saving.
    private val copiedLink = mutableStateOf<String?>(null)
    private val introSeen by lazy { mutableStateOf(getSharedPreferences("intro", MODE_PRIVATE).getBoolean("seen", false)) }

    /** Back in the app with a new link on the clipboard: offer to save it (Android only lets a focused app look). */
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus || locked.value) return
        val graph = wallaby.graph ?: return
        val copied = CopiedLinks.newlyCopied(this) ?: return
        lifecycleScope.launch { graph.library.copiedLinkToOffer(copied)?.let { copiedLink.value = it } }
    }

    /** Leaving the app: the queue may have changed, so the widget catches up. */
    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) {
            wallaby.appLock.left()
            wallaby.visible = false
        }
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
                    val graph by wallaby.graphs.collectAsStateWithLifecycle()
                    val rejected by wallaby.rejected.collectAsStateWithLifecycle()
                    // Not over the lock screen: only the reader may switch this phone to another instance.
                    if (graph == null || !locked.value) pendingLink.value?.let { candidate -> ConfirmConnection(candidate, graph?.connection) }
                    val current = graph
                    if (current == null) {
                        ConnectScreen(
                            notice = linkError.value ?: rejected?.let { stringResource(R.string.main_token_rejected) },
                            initialAddress = rejected.orEmpty(),
                            onConnected = { linkError.value = null; wallaby.connect(it) },
                        )
                    } else if (locked.value) {
                        LockedScreen(onUnlock = ::unlock)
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
        intent.getStringExtra(EXTRA_ENTRY)?.takeIf { it.isNotBlank() }?.let { requestedRoute.value = "entry:$it" }
        if (intent.getBooleanExtra(EXTRA_BRIEFING, false)) playBriefing()
        // The launcher shortcuts.
        when (intent.action) {
            ACTION_LISTEN -> continueListening()
            ACTION_QUEUE -> requestedRoute.value = "queue"
            ACTION_PASSAGE -> requestedRoute.value = "passage"
            ACTION_BRIEFING -> playBriefing()
        }
        if (intent.action == android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) playSearch(intent.getStringExtra(android.app.SearchManager.QUERY).orEmpty())
        // A wallaby://connect link from the QR code in Wallaby's settings connects without typing the token.
        // Any web page can open such a link, so it only connects once the reader confirms the instance.
        val data = intent.data ?: return
        val link = runCatching { connectionLink(data.toString()) }.getOrNull() ?: return
        pendingLink.value = Connection(link.address, link.token)
    }

    /** The Continue listening shortcut: resumes, or plays what is up next; carries on if already playing. */
    private fun continueListening() {
        val graph = wallaby.graph ?: return
        val status = graph.listen.state.narration.status
        if (status == NarrationStatus.Playing || status == NarrationStatus.Preparing) return
        lifecycleScope.launch { com.vibewatch.wallaby.widget.ListenWidgetUpdates.toggle(this@MainActivity) }
    }

    /** Opened from the briefing notification: start today's briefing. */
    private fun playBriefing() {
        val graph = wallaby.graph ?: return
        lifecycleScope.launch {
            val briefing = runCatching { graph.library.latestBriefing() }.getOrNull()
            val artifact = briefing?.artifactId?.takeIf { briefing.status == "ready" } ?: return@launch
            PlaybackConnection.ensure(this@MainActivity)
            graph.listen.play(Track.Overview(artifact, getString(R.string.main_briefing_title)))
        }
    }

    /** "Play … on Wallaby" from the assistant: the best matching article, or the queue when nothing was named. */
    private fun playSearch(query: String) {
        val graph = wallaby.graph ?: return
        lifecycleScope.launch {
            PlaybackConnection.ensure(this@MainActivity)
            if (query.isBlank()) { graph.listen.playQueue(); return@launch }
            val entry = runCatching { graph.library.entries(com.vibewatch.wallaby.core.api.LibraryView.All, query).items.firstOrNull() }.getOrNull()
            if (entry == null) { Toast.makeText(this@MainActivity, getString(R.string.main_nothing_matches, query), Toast.LENGTH_LONG).show(); return@launch }
            graph.listen.play(Track.Article(entry.id, entry.displayTitle, entry.domain, entry.previewImage, entry.listenParagraph))
        }
    }

    @Composable
    private fun ConfirmConnection(candidate: Connection, current: Connection?) {
        val host = URI(candidate.baseUrl).host
        val sameInstance = current?.baseUrl == candidate.baseUrl
        // On the instance already connected, whose the new token is: a link to someone else's
        // account there must say so. (Another instance isn't asked anything before the reader agrees.)
        val account by produceState<Result<Account>?>(null, candidate) {
            if (sameInstance) value = runCatching { WallabyApi(candidate).verify() }
        }
        val otherAccount = account?.getOrNull()?.takeIf { sameInstance && it.id != current?.account }
        AlertDialog(
            onDismissRequest = { pendingLink.value = null },
            title = { Text(stringResource(R.string.main_connect_title, host)) },
            text = {
                val replaces = when {
                    current == null -> ""
                    !sameInstance -> stringResource(R.string.main_connect_replaces_host, URI(current.baseUrl).host)
                    account == null -> stringResource(R.string.main_connect_checking)
                    otherAccount != null -> stringResource(R.string.main_connect_other_account, otherAccount.username)
                    else -> stringResource(R.string.main_connect_replaces_token)
                }
                Text(stringResource(R.string.main_connect_text, host, replaces))
            },
            confirmButton = {
                TextButton(enabled = !sameInstance || account != null, onClick = {
                    pendingLink.value = null
                    lifecycleScope.launch {
                        runCatching { WallabyApi(candidate).verify() }
                            .onSuccess { linkError.value = null; wallaby.connect(candidate.copy(account = it.id)) }
                            .onFailure { problem ->
                                if (current == null) linkError.value = problem.message
                                else Toast.makeText(this@MainActivity, problem.message ?: getString(R.string.connect_failed), Toast.LENGTH_LONG).show()
                            }
                    }
                }) { Text(stringResource(R.string.connect_connect)) }
            },
            dismissButton = { TextButton(onClick = { pendingLink.value = null }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }

    @Composable
    private fun App(graph: AppGraph) {
        // Keyed by the whole connection, so reconnecting with a new token never reuses the old list.
        val key = "${graph.connection.baseUrl} ${graph.connection.token.hashCode()}"
        val model = viewModel<LibraryViewModel>(key = key, factory = factory { LibraryViewModel(graph.library, LibraryOrders(applicationContext), graph.scope) }).library
        // The open screens, most recent last: "queue", "settings", "feeds", "passage", or "entry:<id>[:<paragraph>]".
        var stack by rememberSaveable(key) { mutableStateOf(listOf<String>()) }
        requestedRoute.value?.let { route -> if (stack.lastOrNull() != route) stack = stack + route; requestedRoute.value = null }
        fun push(route: String) { stack = stack + route }
        fun pop() { stack = stack.dropLast(1) }
        // Only what is playing matters here, not each sentence read: the mini player follows those itself.
        val listenState = graph.listen.states.collectAsStateWithLifecycle()
        val playingTrack by remember(listenState) {
            derivedStateOf { listenState.value.let { if (it.narration.status != NarrationStatus.Idle) it.track else null } }
        }
        val playing = playingTrack != null
        val top = stack.lastOrNull()
        val readingTrack = top != null && top.startsWith("entry:") && (playingTrack as? Track.Article)?.entryId == top.split(":")[1]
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
                    onPassage = { push("passage") },
                    onDisconnect = { wallaby.disconnect() },
                    bottomInset = inset,
                )
                top == "queue" -> QueueScreen(graph, onBack = ::pop, bottomInset = inset)
                top == "settings" -> SettingsScreen(graph, onBack = ::pop, onFeeds = { push("feeds") }, bottomInset = inset)
                top == "feeds" -> FeedsScreen(graph, onBack = ::pop, bottomInset = inset)
                // Once added, the book opens in place of the form, at its newest passage.
                top == "passage" -> PassageScreen(graph, onBack = ::pop, onAdded = { stack = stack.dropLast(1) + "entry:$it" }, bottomInset = inset)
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
                            // Opened from the library: the next article listed there, read in its place.
                            next = if (stack.size == 1) model.after(parts[1]) else null,
                            onNext = { id -> stack = stack.dropLast(1) + "entry:$id" },
                            onProgress = { model.progressed(parts[1], it) },
                        )
                    }
                }
            }
            if (showMini) {
                MiniPlayer(
                    session = graph.listen,
                    onOpen = {
                        when (val track = graph.listen.state.track) {
                            is Track.Article -> push("entry:${track.entryId}")
                            else -> if (top != "queue") push("queue")
                        }
                    },
                    modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding(),
                )
            }
            copiedLink.value?.let { link ->
                CopiedLinkOffer(
                    link,
                    onSave = {
                        copiedLink.value = null
                        lifecycleScope.launch {
                            val said = runCatching { graph.library.save(link) }.fold(
                                onSuccess = { saved ->
                                    model.refresh()
                                    if (saved == null) { SyncWork.whenOnline(this@MainActivity); getString(R.string.main_saved_offline) } else getString(R.string.main_saved, saved.entry.displayTitle)
                                },
                                onFailure = { it.message ?: getString(R.string.main_save_failed) },
                            )
                            Toast.makeText(this@MainActivity, said, Toast.LENGTH_SHORT).show()
                        }
                    },
                    onDismiss = { copiedLink.value = null },
                    modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = inset + 8.dp),
                )
            }
        }
    }

    companion object {
        /** The id of an article to open in the reader on launch. */
        const val EXTRA_ENTRY = "com.vibewatch.wallaby.ENTRY"
        /** Set by the briefing notification, to play today's briefing. */
        const val EXTRA_BRIEFING = "com.vibewatch.wallaby.BRIEFING"
        const val ACTION_LISTEN = "com.vibewatch.wallaby.action.LISTEN"
        const val ACTION_QUEUE = "com.vibewatch.wallaby.action.QUEUE"
        const val ACTION_BRIEFING = "com.vibewatch.wallaby.action.BRIEFING"
        const val ACTION_PASSAGE = "com.vibewatch.wallaby.action.PASSAGE"
    }
}

private inline fun <reified T : ViewModel> factory(crossinline create: () -> T) = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <V : ViewModel> create(modelClass: Class<V>): V = create() as V
}
