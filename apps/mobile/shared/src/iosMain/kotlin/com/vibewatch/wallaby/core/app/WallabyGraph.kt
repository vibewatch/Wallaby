@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.vibewatch.wallaby.core.app

import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.api.LibraryOrder
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Preferences
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.library.LibraryModel
import com.vibewatch.wallaby.core.library.LibraryState
import com.vibewatch.wallaby.core.listen.LibraryListenBackend
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.listen.ListenState
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.offline.Sealer
import com.vibewatch.wallaby.core.speech.AudioEnginePlayer
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.Narrator
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.OnnxEngine
import com.vibewatch.wallaby.core.speech.OnnxSpeechModel
import com.vibewatch.wallaby.core.speech.SpeechModelFiles
import com.vibewatch.wallaby.core.speech.SpeechModels
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.plus
import com.vibewatch.wallaby.core.diagnostics.loggingExceptions
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import com.vibewatch.wallaby.core.widget.ListenWidget
import com.vibewatch.wallaby.core.widget.ListenWidgetFeed
import platform.Foundation.NSCalendar
import platform.Foundation.NSDateFormatter
import platform.Foundation.NSLocale
import platform.Foundation.NSTimeZone
import platform.Foundation.localTimeZone
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okio.FileSystem
import okio.Path.Companion.toPath
import platform.Foundation.NSDate
import platform.Foundation.NSProcessInfo
import platform.Foundation.timeIntervalSince1970

/** Stops watching a flow; Swift keeps it for as long as a screen shows the values. */
class Watching internal constructor(private val job: Job) {
    fun cancel() = job.cancel()
}

/**
 * Everything that belongs to one connection on iOS, for the whole app: the API, the offline
 * library under [storeDirectory], and the listening session that Now Playing and the screens
 * share. The Swift app makes one per connection and closes it on disconnecting; it mirrors the
 * Android app's AppGraph.
 */
class WallabyGraph(
    val connection: Connection,
    storeDirectory: String,
    limitBytes: Long,
    /**
     * Opens a voice model in ONNX Runtime, off the main thread: the bundled English one for null,
     * or the downloaded file at a path (the Chinese voice).
     */
    private val loadEngine: (String?) -> OnnxEngine,
    voice: String?,
    speed: Float,
    /** Called on the main thread when the instance rejects the token. */
    onRejected: () -> Unit,
) {
    val scope: CoroutineScope = MainScope() + loggingExceptions
    val api = WallabyApi(connection).apply { this.onRejected = { scope.launch { onRejected() } } }
    val store = OfflineStore(FileSystem.SYSTEM, storeDirectory.toPath(), Sealer.None, limitBytes) { (NSDate().timeIntervalSince1970 * 1000).toLong() }
    val library = Library(api, store)

    private val mutablePreferences = MutableStateFlow<Preferences?>(null)
    val preferences: StateFlow<Preferences?> get() = mutablePreferences

    /** Downloaded voice models, beside the offline library so disconnecting does not delete them. */
    private val modelFiles = SpeechModelFiles(FileSystem.SYSTEM, (storeDirectory.toPath().parent ?: storeDirectory.toPath()) / "speech-models") { url, onBytes ->
        api.download(url, onBytes)
    }
    private val models = SpeechModels(
        modelFiles,
        FileSystem.SYSTEM,
        english = { withContext(Dispatchers.Default) { OnnxSpeechModel(loadEngine(null)) } },
        chinese = { path -> withContext(Dispatchers.Default) { OnnxSpeechModel.kokoro(loadEngine(path)) } },
    )

    val narrator = Narrator(
        scope,
        PlanSource { _, _ -> error("Nothing is open") },
        model = { choice -> models.load(choice) },
        player = AudioEnginePlayer(),
        voice = NarrationVoice.of(voice),
        speed = speed,
        chineseVoice = NarrationVoice.of(voice, "zh"),
        downloads = modelFiles.downloads,
    )
    val backend = LibraryListenBackend(library, scope) { mutablePreferences.value ?: loadPreferences() }
    val listen = ListenSession(scope, narrator, backend) { (NSProcessInfo.processInfo.systemUptime * 1000).toLong() }

    private val widget = MutableStateFlow<ListenWidget?>(null)
    /** Keeps the Continue listening widget up to date; the app hands each change to its widget extension. */
    val widgetFeed = ListenWidgetFeed(scope, listen, store, ::localDate) { widget.value = it }

    /** Delivers what the Continue listening widget should show, each time it changes. */
    fun watchWidget(onEach: (ListenWidget) -> Unit): Watching = watch(widget.filterNotNull(), onEach)

    /** What "Copy diagnostics" puts on the clipboard; the app names its own version and the system's. */
    @Throws(Exception::class)
    suspend fun diagnosticsReport(app: String, system: String, lastExit: String?): String = Diagnostics.report(
        facts = listOf("App" to app, "System" to system, "Instance version" to library.serverVersion()),
        sync = library.syncReport(),
        lastExit = lastExit,
    )

    /** The library list; [savedOrder] and [saveOrder] keep the order chosen for each view on the phone. */
    fun libraryModel(savedOrder: (LibraryView) -> LibraryOrder, saveOrder: (LibraryView, LibraryOrder) -> Unit): LibraryModel = LibraryModel(scope, kept = library::keptPage, waiting = library::waitingLinks, refused = library::refusedLinks, dismissRefused = library::dismissRefusedLinks, stuck = library::stuckChange, discardStuck = library::discardStuckChange, reading = library::continueReading, savedOrder = savedOrder, saveOrder = saveOrder) { request -> library.entries(request.view, request.query, request.page, request.tag, request.site, request.order, request.length) }

    @Throws(Exception::class)
    suspend fun loadPreferences(): Preferences? = runCatching { api.preferences() }.getOrNull()?.also { mutablePreferences.value = it }

    fun preferencesChanged(preferences: Preferences) {
        mutablePreferences.value = preferences
    }

    fun watchListen(onEach: (ListenState) -> Unit): Watching = watch(listen.states, onEach)

    /** The word being spoken, for the views that highlight it; [watchListen] changes only by sentence. */
    fun watchWord(onEach: (IntRange?) -> Unit): Watching = watch(narrator.words, onEach)

    /** Whether the app is in front: only then is each word followed (see [Narrator.setFollowing]). */
    fun setFollowing(on: Boolean) = narrator.setFollowing(on)
    fun watchLibrary(model: LibraryModel, onEach: (LibraryState) -> Unit): Watching = watch(model.state, onEach)
    fun watchPreferences(onEach: (Preferences?) -> Unit): Watching = watch(preferences, onEach)

    /** Delivers each value of [flow] on the main thread until the returned [Watching] is cancelled. */
    fun <T> watch(flow: Flow<T>, onEach: (T) -> Unit): Watching = Watching(scope.launch { flow.collect { onEach(it) } })

    /** Saves the reading position from the graph's scope, so leaving the article does not cancel it. */
    fun saveProgress(entryId: String, fraction: Double) {
        scope.launch { runCatching { library.progress(entryId, fraction) } }
    }

    /**
     * Keeps articles for offline in the background; [done] gets the report, or null when it failed.
     * [fetchVoices] (on a network that isn't costly) also fetches the Chinese voice they need and
     * their images.
     */
    fun prefetch(voice: String, unread: Int, withVoice: Boolean, fetchVoices: Boolean, done: (com.vibewatch.wallaby.core.offline.PrefetchReport?) -> Unit): Cancellable {
        val job = scope.launch {
            // prefetch sends what is waiting first itself.
            val report = runCatching { library.prefetch(NarrationVoice.preference(voice), unread, withVoice, images = fetchVoices, prepareVoice = if (fetchVoices) { download -> modelFiles.get(download.model); modelFiles.get(download.voice) } else null) }.getOrNull()
            done(report)
        }
        return Cancellable { job.cancel() }
    }

    fun close() {
        backend.flush()
        listen.release()
        scope.cancel()
    }
}

/** Made once: a date formatter is costly to set up, and the widget asks for the date with each change. */
private val dayFormatter by lazy {
    NSDateFormatter().apply {
        calendar = NSCalendar(calendarIdentifier = platform.Foundation.NSCalendarIdentifierGregorian)!!
        locale = NSLocale(localeIdentifier = "en_US_POSIX")
        dateFormat = "yyyy-MM-dd"
        // Follows the phone's time zone as it changes (travelling), though the formatter is kept.
        timeZone = NSTimeZone.localTimeZone
    }
}

/** The reader's local date, `YYYY-MM-DD`, as the briefing's date is written. */
private fun localDate(): String = dayFormatter.stringFromDate(NSDate())

/** Work started for Swift that it can stop (iOS ending background time): Swift's task cancellation doesn't reach Kotlin. */
class Cancellable(private val stop: () -> Unit) {
    fun cancel() = stop()
}
