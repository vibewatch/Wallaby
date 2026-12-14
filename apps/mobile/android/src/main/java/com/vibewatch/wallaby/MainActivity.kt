package com.vibewatch.wallaby

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import android.widget.Toast
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.connectionLink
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
    // A connection link waiting for the reader to confirm it.
    private val pendingLink = mutableStateOf<Connection?>(null)
    // An article to open straight away, such as one just saved from the share sheet.
    private val requestedEntry = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = ConnectionStore(this)
        connection.value = store.load()
        // After a rotation the activity is recreated with the same intent; its link was already handled.
        if (savedInstanceState == null) { handleConnectionLink(intent); handleEntryRequest(intent) }
        setContent {
            WallabyTheme {
                Surface {
                    pendingLink.value?.let { candidate -> ConfirmConnection(candidate, connection.value, store) }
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
        handleConnectionLink(intent)
        handleEntryRequest(intent)
    }

    private fun handleEntryRequest(intent: Intent?) {
        intent?.getStringExtra(EXTRA_ENTRY)?.takeIf { it.isNotBlank() }?.let { requestedEntry.value = it }
    }

    /**
     * A wallaby://connect link from the QR code in Wallaby's settings connects without typing the token.
     * Any web page can open such a link, so it only connects once the reader confirms the instance.
     */
    private fun handleConnectionLink(intent: Intent?) {
        val data = intent?.data ?: return
        val link = runCatching { connectionLink(data.toString()) }.getOrNull() ?: return
        pendingLink.value = Connection(link.address, link.token)
    }

    @androidx.compose.runtime.Composable
    private fun ConfirmConnection(candidate: Connection, current: Connection?, store: ConnectionStore) {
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
                            .onSuccess { store.save(candidate); linkError.value = null; connection.value = candidate }
                            .onFailure { problem ->
                                if (connection.value == null) linkError.value = problem.message
                                else Toast.makeText(this@MainActivity, problem.message ?: "Could not connect.", Toast.LENGTH_LONG).show()
                            }
                    }
                }) { Text("Connect") }
            },
            dismissButton = { TextButton(onClick = { pendingLink.value = null }) { Text("Cancel") } },
        )
    }

    @androidx.compose.runtime.Composable
    private fun Library(current: Connection, onDisconnect: () -> Unit, onRejected: () -> Unit) {
        // A revoked token returns to the connect screen instead of failing every request.
        val api = remember(current) { WallabyApi(current).apply { this.onRejected = { runOnUiThread(onRejected) } } }
        // Keyed by the whole connection, so reconnecting with a new token never reuses the old client.
        val model = viewModel<LibraryViewModel>(key = "${current.baseUrl} ${current.token.hashCode()}", factory = factory { LibraryViewModel(api) }).library
        var openEntry by rememberSaveable { mutableStateOf<String?>(null) }
        requestedEntry.value?.let { openEntry = it; requestedEntry.value = null }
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
                persistProgress = { id, fraction ->
                    model.progressed(id, fraction)
                    lifecycleScope.launch { runCatching { api.progress(id, fraction) } }
                },
            )
        }
    }

    companion object {
        /** The id of an article to open in the reader on launch. */
        const val EXTRA_ENTRY = "com.vibewatch.wallaby.ENTRY"
    }
}

private const val REJECTED = "Your API token was rejected or revoked. Connect again with a new token from Settings."

private inline fun <reified T : ViewModel> factory(crossinline create: () -> T) = object : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <V : ViewModel> create(modelClass: Class<V>): V = create() as V
}
