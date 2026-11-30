package com.vibewatch.wallaby.ui

import android.content.Context
import android.content.Intent
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import com.vibewatch.wallaby.data.Entry
import com.vibewatch.wallaby.data.WallabyApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * One saved article. [onChanged] receives the entry after archiving or
 * starring; [onDeleted] after deletion; [persistProgress] runs outside this
 * screen so leaving it does not cancel the last save.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReaderScreen(
    entryId: String,
    api: WallabyApi,
    onBack: () -> Unit,
    onChanged: (Entry) -> Unit,
    onDeleted: (String) -> Unit,
    persistProgress: (String, Double) -> Unit,
) {
    val context = LocalContext.current
    val dark = isSystemInDarkTheme()
    var entry by remember { mutableStateOf<Entry?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var progress by remember { mutableDoubleStateOf(0.0) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    BackHandler(onBack = onBack)
    LaunchedEffect(entryId) {
        runCatching { api.entry(entryId) }
            .onSuccess { entry = it; progress = it.readingProgress }
            .onFailure { error = it.message ?: "The article could not load." }
    }
    // Save progress while reading, at most every few seconds, and once more on leaving.
    LaunchedEffect(entryId) {
        var saved = -1.0
        while (true) {
            delay(5_000)
            if (entry != null && progress > saved + 0.02) { saved = progress; persistProgress(entryId, progress) }
        }
    }
    DisposableEffect(entryId) { onDispose { if (entry != null) persistProgress(entryId, progress) } }

    fun change(update: suspend () -> Entry, message: String) {
        scope.launch {
            runCatching { update() }
                .onSuccess { updated -> entry = updated.copy(content = entry?.content); onChanged(updated); snackbar.showSnackbar(message) }
                .onFailure { snackbar.showSnackbar(it.message ?: "The change could not be saved.") }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {},
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                actions = {
                    val current = entry ?: return@TopAppBar
                    IconButton(onClick = { change({ api.update(current.id, starred = !current.starred) }, if (current.starred) "Star removed" else "Starred") }) {
                        Icon(Icons.Default.Star, if (current.starred) "Remove star" else "Star", tint = if (current.starred) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f))
                    }
                    IconButton(onClick = { change({ api.update(current.id, archived = !current.archived) }, if (current.archived) "Moved back to unread" else "Archived") }) {
                        Icon(Icons.Default.Done, if (current.archived) "Mark unread" else "Archive", tint = if (current.archived) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    IconButton(onClick = { share(context, current) }) { Icon(Icons.Default.Share, "Share") }
                    Box {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Default.MoreVert, "More") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text("Open original") }, onClick = { menu = false; openInBrowser(context, current.url) })
                            DropdownMenuItem(text = { Text("Delete") }, onClick = { menu = false; confirmDelete = true })
                        }
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) {
            val current = entry
            when {
                current != null -> ArticleView(current, api, dark, initialProgress = current.readingProgress) { progress = maxOf(progress, it) }
                error != null -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(error!!, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = onBack) { Text("Back to the library") }
                }
                else -> CircularProgressIndicator()
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete this article?") },
            text = { Text("Its saved copy and notes are removed. This cannot be undone.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        runCatching { api.delete(entryId) }
                            .onSuccess { entry = null; onDeleted(entryId) }
                            .onFailure { snackbar.showSnackbar(it.message ?: "The article could not be deleted.") }
                    }
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun ArticleView(entry: Entry, api: WallabyApi, dark: Boolean, initialProgress: Double, onProgress: (Double) -> Unit) {
    val context = LocalContext.current
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag("article"),
        factory = { viewContext ->
            WebView(viewContext).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                webViewClient = object : WebViewClient() {
                    // Links leave the reading view for the browser instead of navigating inside it.
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url
                        if (url.scheme == "http" || url.scheme == "https") openInBrowser(context, url.toString())
                        return true
                    }

                    override fun onPageFinished(view: WebView, url: String?) {
                        if (initialProgress in 0.02..0.98) view.postDelayed({ view.scrollTo(0, (scrollableHeight(view) * initialProgress).toInt()) }, 250)
                    }
                }
                setOnScrollChangeListener { view, _, scrollY, _, _ ->
                    val height = scrollableHeight(view as WebView)
                    if (height > 0) onProgress((scrollY.toDouble() / height).coerceIn(0.0, 1.0))
                }
                // Relative URLs, such as images Wallaby stored locally under /media/, resolve against the instance.
                loadDataWithBaseURL("${api.baseUrl}/", readerDocument(entry, dark), "text/html", "utf-8", null)
            }
        },
    )
}

private fun scrollableHeight(view: WebView): Int = (view.contentHeight * view.resources.displayMetrics.density - view.height).toInt()

private fun share(context: Context, entry: Entry) {
    val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, entry.title).putExtra(Intent.EXTRA_TEXT, entry.url)
    context.startActivity(Intent.createChooser(intent, null))
}

fun openInBrowser(context: Context, url: String) {
    CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, url.toUri())
}
