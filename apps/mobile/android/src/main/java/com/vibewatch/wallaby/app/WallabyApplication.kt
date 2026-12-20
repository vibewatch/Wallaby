package com.vibewatch.wallaby.app

import android.app.Application
import android.content.Context
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.data.KeystoreSealer
import com.vibewatch.wallaby.diagnostics.AppDiagnostics
import com.vibewatch.wallaby.core.widget.ListenWidgets
import com.vibewatch.wallaby.widget.ListenWidgetUpdates
import com.vibewatch.wallaby.ui.PreviewImages
import com.vibewatch.wallaby.work.BackgroundWork
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Holds the connection and its [AppGraph] for every screen, the playback service, and background work. */
class WallabyApplication : Application() {
    private val connections by lazy { ConnectionStore(this) }
    private val mutableGraph = MutableStateFlow<AppGraph?>(null)
    private val transitions = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val transitionLock = Mutex()
    val graphs: StateFlow<AppGraph?> get() = mutableGraph
    /** Set when the instance rejected the token, for the connect screen to explain. */
    val rejected = MutableStateFlow<String?>(null)
    /** The optional app lock; locked from the start of the process when it is on. */
    val appLock by lazy { AppLocks.load(this) }
    /**
     * Startup work no screen waits for (opening the image cache on disk) runs here, off the main
     * thread, so the first frame comes sooner. Scheduling and cancelling background work stay on the
     * caller's thread: WorkManager already does them on its own, and cancelling must come first.
     */
    private val chores = Executors.newSingleThreadExecutor { work -> Thread(work, "wallaby-chores").apply { isDaemon = true } }

    override fun onCreate() {
        super.onCreate()
        AppDiagnostics.install(this)
        // Preview images are kept on disk too, so a card seen before isn't downloaded again after
        // the app restarts (stored images are immutable; others follow their own caching headers).
        chores.execute { runCatching { android.net.http.HttpResponseCache.install(java.io.File(cacheDir, "images"), 32L * 1024 * 1024) } }
        connections.load()?.let { open(it) }
    }

    /**
     * Forgets the pictures and pages cached outside the sealed offline store: the image cache on disk
     * (private pictures, with their signed addresses), the reader's web view cache, and the previews in
     * memory. Then a fresh, empty image cache is opened.
     */
    private fun forgetCachedPages() {
        PreviewImages.clear()
        // WebView wants the main thread; a rejected token disconnects from whichever thread asked.
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            runCatching { android.webkit.WebView(this).apply { clearCache(true); destroy() } }
            runCatching { android.webkit.WebStorage.getInstance().deleteAllData() }
            runCatching { android.webkit.CookieManager.getInstance().removeAllCookies(null) }
        }
        chores.execute {
            runCatching { android.net.http.HttpResponseCache.getInstalled()?.delete() }
            runCatching { android.net.http.HttpResponseCache.install(java.io.File(cacheDir, "images"), 32L * 1024 * 1024) }
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        PreviewImages.trim(level)
    }

    val graph: AppGraph? get() = mutableGraph.value

    /**
     * Whether the app's screen is showing. Only then does the voice follow each word for the
     * highlight; listening with the screen off or another app in front looks at the position
     * now and then, which lets the phone sleep between.
     */
    var visible = false
        set(value) {
            field = value
            graph?.narrator?.setFollowing(value)
        }

    fun connect(connection: Connection) {
        transitions.launch { transitionLock.withLock { connectNow(connection) } }
    }

    private suspend fun connectNow(connection: Connection) {
        // Another instance or another account on it (a connect link, signing in as someone else): what
        // this phone keeps, and changes not yet sent, belong to the one before. They are parked for it
        // (sent if the phone connects as it again), so the new one never receives them; the pictures
        // and pages cached for it go.
        mutableGraph.value?.let { previous ->
            BackgroundWork.cancel(this)
            mutableGraph.value = null
            previous.close()
            if (previous.connection.owner != connection.owner) {
                previous.library.clearKeepingChanges()
                forgetCachedPages()
            }
        }
        connections.save(connection)
        rejected.value = null
        open(connection)
    }

    /**
     * Disconnecting forgets the token and everything kept offline. When the instance refused the token
     * ([keepChanges]), changes made offline stay, with the key they are sealed with, and are sent once
     * the phone connects to that instance again.
     * The returned job completes after the graph has stopped and its storage has been cleared.
     */
    fun disconnect(keepChanges: Boolean = false): Job =
        transitions.launch { transitionLock.withLock { disconnectNow(keepChanges) } }

    private suspend fun disconnectNow(keepChanges: Boolean) {
        // Background work and the graph stop first, so nothing writes into the store while it is deleted.
        BackgroundWork.cancel(this)
        val previous = mutableGraph.value
        mutableGraph.value = null
        previous?.let { it.close(); if (keepChanges) it.library.clearKeepingChanges() else it.library.clear() }
        connections.clear()
        if (!keepChanges) KeystoreSealer.forget(filesDir)
        forgetCachedPages()
        ListenWidgetUpdates.show(this, ListenWidgets.disconnected)
    }

    private fun open(connection: Connection) {
        PreviewImages.instanceHost = com.vibewatch.wallaby.core.api.hostOf(connection.baseUrl)
        val opened = AppGraph(this, connection) {}
        opened.api.onRejected = {
            transitions.launch {
                transitionLock.withLock {
                    if (mutableGraph.value === opened) {
                        rejected.value = connection.baseUrl
                        disconnectNow(keepChanges = true)
                    }
                }
            }
        }
        mutableGraph.value = opened.also { it.narrator.setFollowing(visible) }
        BackgroundWork.schedule(this)
    }
}

val Context.wallaby: WallabyApplication get() = applicationContext as WallabyApplication
