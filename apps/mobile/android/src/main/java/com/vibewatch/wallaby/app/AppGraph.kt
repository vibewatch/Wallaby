package com.vibewatch.wallaby.app

import com.vibewatch.wallaby.core.diagnostics.loggingExceptions
import android.content.Context
import android.os.SystemClock
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Preferences
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.listen.LibraryListenBackend
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.Narrator
import com.vibewatch.wallaby.core.speech.PlanSource
import com.vibewatch.wallaby.core.speech.ModelDownload
import com.vibewatch.wallaby.core.speech.SpeechModelFiles
import com.vibewatch.wallaby.core.speech.SpeechModels
import com.vibewatch.wallaby.data.KeystoreSealer
import com.vibewatch.wallaby.data.ListenSettings
import com.vibewatch.wallaby.data.OfflineSettings
import com.vibewatch.wallaby.speech.AudioTrackPlayer
import com.vibewatch.wallaby.speech.VoiceModel
import com.vibewatch.wallaby.core.widget.ListenWidgetFeed
import com.vibewatch.wallaby.widget.ListenWidgetUpdates
import java.time.LocalDate
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okio.FileSystem
import okio.Path.Companion.toOkioPath

/**
 * Everything that belongs to one connection, for the whole process: the API, the offline
 * library, and the listening session, which outlives screens so playback continues in the
 * background and from the lock screen.
 */
class AppGraph(context: Context, val connection: Connection, onRejected: () -> Unit) {
    private val appContext = context.applicationContext
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + loggingExceptions)
    val api = WallabyApi(connection).apply { this.onRejected = onRejected }
    val offlineSettings = OfflineSettings(appContext)
    val store = OfflineStore(FileSystem.SYSTEM, appContext.filesDir.toOkioPath() / "offline", KeystoreSealer(appContext.filesDir), offlineSettings.limitMb * 1024L * 1024L) { System.currentTimeMillis() }
    val library = Library(api, store)
    val listenSettings = ListenSettings(appContext)

    private val mutablePreferences = MutableStateFlow<Preferences?>(null)
    /** The reader's settings on the instance, once loaded. */
    val preferences: StateFlow<Preferences?> get() = mutablePreferences

    /** Downloaded voice models (the Chinese voice), kept apart from the offline library and its limit. */
    private val modelFiles = SpeechModelFiles(FileSystem.SYSTEM, appContext.filesDir.toOkioPath() / "speech-models") { url, onBytes ->
        api.download(url, onBytes)
    }
    private val models = SpeechModels(
        modelFiles,
        FileSystem.SYSTEM,
        english = { VoiceModel.get(appContext) },
        chinese = { path -> VoiceModel.chinese(path) },
    )

    val narrator = Narrator(
        scope,
        PlanSource { _, _ -> error("Nothing is open") },
        model = { choice -> models.load(choice) },
        player = AudioTrackPlayer(),
        voice = NarrationVoice.of(listenSettings.voice),
        speed = listenSettings.speed,
        chineseVoice = NarrationVoice.of(listenSettings.voice, "zh"),
        downloads = modelFiles.downloads,
    )

    /** Fetches a downloaded voice's files ahead of listening, for offline use. */
    suspend fun prepareVoice(download: ModelDownload) {
        modelFiles.get(download.model)
        modelFiles.get(download.voice)
    }
    val backend = LibraryListenBackend(library, scope) { mutablePreferences.value ?: loadPreferences() }
    val listen = ListenSession(scope, narrator, backend) { SystemClock.elapsedRealtime() }
    /** Keeps the Continue listening widget up to date. */
    val widgetFeed = ListenWidgetFeed(scope, listen, store, { LocalDate.now().toString() }) { widget -> ListenWidgetUpdates.show(appContext, widget) }

    suspend fun loadPreferences(): Preferences? = runCatching { api.preferences() }.getOrNull()?.also { mutablePreferences.value = it }

    fun preferencesChanged(preferences: Preferences) {
        mutablePreferences.value = preferences
    }

    suspend fun close() {
        api.onRejected = null
        listen.release()
        scope.coroutineContext[Job]!!.cancelAndJoin()
    }
}
