package com.vibewatch.wallaby.app

import android.app.Application
import android.content.Context
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.data.KeystoreSealer
import com.vibewatch.wallaby.diagnostics.AppDiagnostics
import com.vibewatch.wallaby.core.widget.ListenWidgets
import com.vibewatch.wallaby.widget.ListenWidgetUpdates
import com.vibewatch.wallaby.work.BackgroundWork
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** Holds the connection and its [AppGraph] for every screen, the playback service, and background work. */
class WallabyApplication : Application() {
    private val connections by lazy { ConnectionStore(this) }
    private val mutableGraph = MutableStateFlow<AppGraph?>(null)
    val graphs: StateFlow<AppGraph?> get() = mutableGraph
    /** Set when the instance rejected the token, for the connect screen to explain. */
    val rejected = MutableStateFlow<String?>(null)
    /** The optional app lock; locked from the start of the process when it is on. */
    val appLock by lazy { AppLocks.load(this) }

    override fun onCreate() {
        super.onCreate()
        AppDiagnostics.install(this)
        // Preview images are kept on disk too, so a card seen before isn't downloaded again after
        // the app restarts (stored images are immutable; others follow their own caching headers).
        runCatching { android.net.http.HttpResponseCache.install(java.io.File(cacheDir, "images"), 32L * 1024 * 1024) }
        connections.load()?.let { open(it) }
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
        // Another instance (a connect link): what this phone keeps, and changes not yet sent, belong
        // to the one before. They are parked for it (sent if the phone connects to it again), so the new one never receives them.
        mutableGraph.value?.takeIf { it.connection.baseUrl != connection.baseUrl }?.let { previous ->
            BackgroundWork.cancel(this)
            previous.close()
            previous.library.clearKeepingChanges()
            mutableGraph.value = null
        }
        connections.save(connection)
        rejected.value = null
        open(connection)
    }

    /**
     * Disconnecting forgets the token and everything kept offline. When the instance refused the token
     * ([keepChanges]), changes made offline stay, with the key they are sealed with, and are sent once
     * the phone connects to that instance again.
     */
    fun disconnect(keepChanges: Boolean = false) {
        // Background work and the graph stop first, so nothing writes into the store while it is deleted.
        BackgroundWork.cancel(this)
        mutableGraph.value?.let { it.close(); if (keepChanges) it.library.clearKeepingChanges() else it.library.clear() }
        mutableGraph.value = null
        connections.clear()
        if (!keepChanges) KeystoreSealer.forget(filesDir)
        ListenWidgetUpdates.show(this, ListenWidgets.disconnected)
    }

    private fun open(connection: Connection) {
        mutableGraph.value?.close()
        mutableGraph.value = AppGraph(this, connection) {
            rejected.value = connection.baseUrl
            disconnect(keepChanges = true)
        }.also { it.narrator.setFollowing(visible) }
        BackgroundWork.schedule(this)
    }
}

val Context.wallaby: WallabyApplication get() = applicationContext as WallabyApplication
