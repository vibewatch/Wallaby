package com.vibewatch.wallaby

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.vibewatch.wallaby.data.Connection
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.data.WallabyApi
import com.vibewatch.wallaby.data.connectionLink
import com.vibewatch.wallaby.ui.ConnectScreen
import com.vibewatch.wallaby.ui.LibraryScreen
import com.vibewatch.wallaby.ui.LibraryViewModel
import com.vibewatch.wallaby.ui.ReaderScreen
import com.vibewatch.wallaby.ui.WallabyTheme
import kotlinx.coroutines.launch
import java.net.URI

class MainActivity : ComponentActivity() {
    private val connection = mutableStateOf<Connection?>(null)
    private val linkError = mutableStateOf<String?>(null)
    private val lastAddress = mutableStateOf("")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = ConnectionStore(this)
        connection.value = store.load()
        handleConnectionLink(intent, store)
        setContent {
            WallabyTheme {
                Surface {
                    val current = connection.value
                    if (current == null) {
                        ConnectScreen(notice = linkError.value, initialAddress = lastAddress.value, onConnected = { store.save(it); linkError.value = null; connection.value = it })
                    } else {
                        Library(
                            current,
                            onDisconnect = { store.clear(); connection.value = null },
                            onRejected = { store.clear(); lastAddress.value = current.baseUrl; linkError.value = REJECTED; connection.value = null },
                        )
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleConnectionLink(intent, ConnectionStore(this))
    }

    /** A wallaby://connect link from the QR code in Wallaby's settings connects without typing the token. */
    private fun handleConnectionLink(intent: Intent?, store: ConnectionStore) {
        val data = intent?.data ?: return
        val (baseUrl, token) = runCatching { connectionLink(URI(data.toString())) }.getOrNull() ?: return
        val candidate = Connection(baseUrl, token)
        lifecycleScope.launch {
            runCatching { WallabyApi(candidate).verify() }
                .onSuccess { store.save(candidate); connection.value = candidate }
                .onFailure { linkError.value = it.message }
        }
    }

    @androidx.compose.runtime.Composable
    private fun Library(current: Connection, onDisconnect: () -> Unit, onRejected: () -> Unit) {
        // A revoked token returns to the connect screen instead of failing every request.
        val api = remember(current) { WallabyApi(current).apply { this.onRejected = { runOnUiThread(onRejected) } } }
        // Keyed by the whole connection, so reconnecting with a new token never reuses the old client.
        val model: LibraryViewModel = viewModel(key = "${current.baseUrl} ${current.token.hashCode()}", factory = factory { LibraryViewModel(api) })
        var openEntry by rememberSaveable { mutableStateOf<String?>(null) }
        val entryId = openEntry
        if (entryId == null) {
            LibraryScreen(model, api, onOpen = { openEntry = it.id }, onDisconnect = onDisconnect)
        } else {
            ReaderScreen(
                entryId = entryId,
                api = api,
                onBack = { openEntry = null },
                onChanged = model::replace,
                onDeleted = { model.remove(it); openEntry = null },
                // The activity's scope outlives the reader, so the last position is saved after leaving it.
                persistProgress = { id, fraction -> lifecycleScope.launch { runCatching { api.progress(id, fraction) } } },
            )
        }
    }
}

private const val REJECTED = "Your API token was rejected or revoked. Connect again with a new token from Settings."

private inline fun <reified T : ViewModel> factory(crossinline create: () -> T) = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <V : ViewModel> create(modelClass: Class<V>): V = create() as V
}
