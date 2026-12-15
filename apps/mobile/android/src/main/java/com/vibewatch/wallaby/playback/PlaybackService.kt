package com.vibewatch.wallaby.playback

import com.vibewatch.wallaby.core.diagnostics.loggingExceptions
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import android.widget.Toast
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionCommands
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.vibewatch.wallaby.MainActivity
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.speech.NarrationStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.guava.future
import kotlinx.coroutines.launch

/**
 * Keeps listening going with the screen off or in another app: a foreground media service with the
 * notification and lock screen controls, headset and car buttons, audio focus (calls and navigation
 * prompts pause it; speech ducked under them can't be followed), and a pause when headphones are
 * unplugged. Android Auto browses today's briefing, the listen queue, and unread articles here.
 * Highlight sentence, on the notification, lock screen and car, keeps what is being read as a highlight.
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + loggingExceptions)
    private var session: MediaLibrarySession? = null
    private var watching: Job? = null
    private lateinit var audio: AudioManager
    private var focus: AudioFocusRequest? = null
    private var resumeOnFocus = false
    private var noisyRegistered = false

    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) graph()?.listen?.pause()
        }
    }

    override fun onCreate() {
        super.onCreate()
        audio = getSystemService(AudioManager::class.java)
        scope.launch {
            wallaby.graphs.collect { graph -> attach(graph) }
        }
    }

    private fun graph(): AppGraph? = wallaby.graph

    private fun attach(graph: AppGraph?) {
        watching?.cancel()
        session?.run { player.release(); release() }
        session = null
        if (graph == null) { abandonFocus(); stopSelf(); return }
        val player = SessionPlayer(mainLooper, graph.listen) { item -> trackFor(graph, item) }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        session = MediaLibrarySession.Builder(this, player, LibraryCallback(graph))
            .setSessionActivity(open)
            .setMediaButtonPreferences(listOf(highlightButton))
            .build()
        watching = scope.launch {
            var wasPlaying = false
            graph.listen.states.collect { state ->
                player.update(state)
                val playing = state.narration.status == NarrationStatus.Playing || state.narration.status == NarrationStatus.Preparing
                if (playing && !wasPlaying) { requestFocus(); registerNoisy() }
                if (!playing && wasPlaying) unregisterNoisy()
                if (state.track == null) abandonFocus()
                wasPlaying = playing
            }
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        val status = graph()?.listen?.state?.narration?.status
        if (status != NarrationStatus.Playing && status != NarrationStatus.Preparing) stopSelf()
    }

    override fun onDestroy() {
        unregisterNoisy()
        abandonFocus()
        session?.run { player.release(); release() }
        session = null
        scope.cancel()
        super.onDestroy()
    }

    private fun requestFocus() {
        val request = focus ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            // Speech ducked under a navigation prompt can't be followed: pause instead.
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener { change -> onFocusChange(change) }
            .build()
            .also { focus = it }
        if (audio.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) graph()?.listen?.pause()
    }

    private fun onFocusChange(change: Int) {
        val listen = graph()?.listen ?: return
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> { resumeOnFocus = false; listen.pause(); abandonFocus() }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                resumeOnFocus = listen.state.narration.status == NarrationStatus.Playing
                listen.pause()
            }
            AudioManager.AUDIOFOCUS_GAIN -> if (resumeOnFocus) { resumeOnFocus = false; listen.resume() }
        }
    }

    private fun abandonFocus() {
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }

    private fun registerNoisy() {
        if (noisyRegistered) return
        ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), ContextCompat.RECEIVER_NOT_EXPORTED)
        noisyRegistered = true
    }

    private fun unregisterNoisy() {
        if (!noisyRegistered) return
        runCatching { unregisterReceiver(noisy) }
        noisyRegistered = false
    }

    private fun trackFor(graph: AppGraph, item: MediaItem): Track? {
        val id = item.mediaId
        // A queued article starts where it was left, on any device, as it does in the app.
        graph.listen.states.value.queue.mapNotNull(Track::of).firstOrNull { it.key == id }?.let { return it }
        val title = item.mediaMetadata.title?.toString().orEmpty()
        return when {
            id.startsWith("entry:") -> Track.Article(id.removePrefix("entry:"), title, item.mediaMetadata.artist?.toString())
            id.startsWith("overview:") -> Track.Overview(id.removePrefix("overview:"), title.ifBlank { "Audio overview" })
            else -> null
        }
    }

    /** What Android Auto shows: titles and sources only, never the text, as driving apps should. */
    private inner class LibraryCallback(private val graph: AppGraph) : MediaLibrarySession.Callback {
        /**
         * The system, this app, its notification, Android Auto and apps Android trusts with media
         * control browse the library, search it and highlight. Any other installed app may only play,
         * pause and seek what is already playing: it must not read titles or act as the reader.
         */
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
            val trusted = controller.isTrusted || controller.packageName == packageName ||
                session.isMediaNotificationController(controller) ||
                (session as? MediaLibrarySession)?.let { it.isAutomotiveController(controller) || it.isAutoCompanionController(controller) } == true ||
                (controller.isPackageNameVerified && controller.packageName in TRUSTED_CONTROLLERS)
            if (trusted) {
                return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                    .setAvailableSessionCommands(MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon().add(HIGHLIGHT).build())
                    .build()
            }
            Diagnostics.info("playback.limited_controller")
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(SessionCommands.EMPTY)
                .setAvailablePlayerCommands(
                    Player.Commands.Builder().addAll(
                        // Not the title or metadata: what someone is reading stays with apps they trust.
                        Player.COMMAND_PLAY_PAUSE, Player.COMMAND_STOP, Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
                    ).build(),
                )
                .build()
        }

        /** Highlight sentence: keeps what is being read as a highlight, and says so. */
        override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo, customCommand: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
            if (customCommand.customAction != HIGHLIGHT.customAction) return super.onCustomCommand(session, controller, customCommand, args)
            return scope.future {
                val highlight = runCatching { graph.library.highlightListening(graph.listen.state) }.getOrNull()
                val said = if (highlight != null) "Highlighted: “${highlight.quote.take(60)}”" else "Nothing to highlight right now"
                Toast.makeText(this@PlaybackService, said, Toast.LENGTH_SHORT).show()
                if (highlight != null) SessionResult(SessionResult.RESULT_SUCCESS, Bundle().apply { putString(HIGHLIGHT_ID, highlight.id) })
                else SessionResult(SessionError.ERROR_BAD_VALUE)
            }
        }

        override fun onGetLibraryRoot(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, params: LibraryParams?): ListenableFuture<LibraryResult<MediaItem>> =
            Futures.immediateFuture(LibraryResult.ofItem(folder(ROOT, "Wallaby"), params))

        override fun onGetItem(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, mediaId: String): ListenableFuture<LibraryResult<MediaItem>> =
            Futures.immediateFuture(LibraryResult.ofItem(MediaItem.Builder().setMediaId(mediaId).build(), null))

        override fun onGetChildren(session: MediaLibrarySession, browser: MediaSession.ControllerInfo, parentId: String, page: Int, pageSize: Int, params: LibraryParams?): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
            scope.future {
                val items: List<MediaItem> = when (parentId) {
                    ROOT -> buildList {
                        val briefing = runCatching { graph.library.latestBriefing() }.getOrNull()
                        if (briefing?.status == "ready" && briefing.artifactId != null) add(playable(Track.Overview(briefing.artifactId!!, "Today’s briefing")))
                        add(folder(QUEUE, "Listen queue"))
                        add(folder(UNREAD, "Unread"))
                    }
                    QUEUE -> runCatching { graph.library.queue() }.getOrDefault(emptyList()).mapNotNull(Track::of).map(::playable)
                    UNREAD -> runCatching { graph.library.entries(LibraryView.Unread).items }.getOrDefault(emptyList()).take(20).map {
                        playable(Track.Article(it.id, it.displayTitle, it.domain, it.previewImage, it.listenParagraph))
                    }
                    else -> emptyList()
                }
                LibraryResult.ofItemList(ImmutableList.copyOf(items), params)
            }

        // "Play <title> on Wallaby": a voice search arrives as an item with only a search query. An empty
        // query plays the listen queue, otherwise the best match among saved articles.
        override fun onAddMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>): ListenableFuture<MutableList<MediaItem>> {
            val query = mediaItems.singleOrNull()?.requestMetadata?.searchQuery ?: return Futures.immediateFuture(mediaItems)
            val graph = wallaby.graph ?: return Futures.immediateFuture(mediaItems)
            return graph.scope.future {
                val tracks = if (query.isBlank()) {
                    runCatching { graph.library.queue() }.getOrDefault(emptyList()).mapNotNull(Track::of)
                } else {
                    runCatching { graph.library.entries(LibraryView.All, query).items }.getOrDefault(emptyList()).take(1).map {
                        Track.Article(it.id, it.displayTitle, it.domain, it.previewImage, it.listenParagraph)
                    }
                }
                tracks.map(::playable).toMutableList()
            }
        }

        private fun folder(id: String, title: String) = MediaItem.Builder().setMediaId(id).setMediaMetadata(
            MediaMetadata.Builder().setTitle(title).setIsBrowsable(true).setIsPlayable(false).setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED).build(),
        ).build()

        private fun playable(track: Track) = MediaItem.Builder().setMediaId(track.key).setMediaMetadata(
            MediaMetadata.Builder().setTitle(track.title).setArtist(track.subtitle).setIsBrowsable(false).setIsPlayable(true)
                .setArtworkUri(track.imageUrl?.let(android.net.Uri::parse)).setExtras(Bundle()).build(),
        ).build()
    }

    private val highlightButton by lazy {
        CommandButton.Builder(CommandButton.ICON_BOOKMARK_UNFILLED)
            .setDisplayName("Highlight sentence")
            .setSessionCommand(HIGHLIGHT)
            .build()
    }

    companion object {
        /** The session's custom command that keeps the sentence being read as a highlight. */
        val HIGHLIGHT = SessionCommand("com.vibewatch.wallaby.HIGHLIGHT", Bundle.EMPTY)

        /** Google's apps that play from voice ("Play … on Wallaby") or the car, besides those Android trusts. */
        private val TRUSTED_CONTROLLERS = setOf(
            "com.google.android.googlequicksearchbox",
            "com.google.android.projection.gearhead",
            "com.google.android.carassistant",
        )
        /** In the command's result: the highlight's id. */
        const val HIGHLIGHT_ID = "highlightId"
        private const val ROOT = "root"
        private const val QUEUE = "queue"
        private const val UNREAD = "unread"
    }
}
