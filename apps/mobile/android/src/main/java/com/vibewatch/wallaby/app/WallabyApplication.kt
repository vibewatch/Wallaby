package com.vibewatch.wallaby.app

import android.app.Application
import android.content.Context
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.data.KeystoreSealer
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
        connections.load()?.let { open(it) }
    }

    val graph: AppGraph? get() = mutableGraph.value

    fun connect(connection: Connection) {
        connections.save(connection)
        rejected.value = null
        open(connection)
    }

    /** Disconnecting forgets the token and everything kept offline. */
    fun disconnect() {
        // Closed first, so nothing it runs writes into the store while it is deleted.
        mutableGraph.value?.let { it.close(); it.library.clear() }
        mutableGraph.value = null
        connections.clear()
        KeystoreSealer.forget()
        BackgroundWork.cancel(this)
        ListenWidgetUpdates.show(this, ListenWidgets.disconnected)
    }

    private fun open(connection: Connection) {
        mutableGraph.value?.close()
        mutableGraph.value = AppGraph(this, connection) {
            rejected.value = connection.baseUrl
            disconnect()
        }
        BackgroundWork.schedule(this)
    }
}

val Context.wallaby: WallabyApplication get() = applicationContext as WallabyApplication
