package com.vibewatch.wallaby.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.RssFeed
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.Feed
import kotlinx.coroutines.launch

/**
 * The sites the reader follows by RSS or Atom, with the last check's error, to unfollow. Following
 * is done from the share card; importing OPML stays on the web.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeedsScreen(graph: AppGraph, onBack: () -> Unit, bottomInset: Dp = 0.dp) {
    var feeds by remember { mutableStateOf<List<Feed>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf<Feed?>(null) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    BackHandler(onBack = onBack)
    LaunchedEffect(graph) {
        runCatching { graph.api.feeds() }.onSuccess { feeds = it }.onFailure { error = it.message ?: "Your subscriptions could not load." }
    }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Subscriptions") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        val list = feeds
        when {
            error != null -> EmptyState(Icons.Rounded.CloudOff, "Can’t load your subscriptions", error!!, modifier = Modifier.padding(padding))
            list == null -> {}
            list.isEmpty() -> EmptyState(Icons.Rounded.RssFeed, "No subscriptions yet", "Share a page from a blog or news site to Wallaby and choose Follow this site. New posts then arrive in your library.", modifier = Modifier.padding(padding))
            else -> LazyColumn(Modifier.padding(padding).fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp + bottomInset)) {
                items(list, key = { it.id }) { feed ->
                    ListItem(
                        leadingContent = { Icon(Icons.Rounded.RssFeed, null, tint = if (feed.error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary) },
                        headlineContent = { Text(feed.displayTitle, maxLines = 1) },
                        supportingContent = {
                            Text(
                                feed.error?.let { "Last check failed: $it" } ?: (feed.siteUrl ?: feed.url).removePrefix("https://").removePrefix("http://").removeSuffix("/"),
                                color = if (feed.error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 2,
                            )
                        },
                        trailingContent = { IconButton(onClick = { confirm = feed }) { Icon(Icons.Rounded.DeleteOutline, "Unfollow ${feed.displayTitle}") } },
                    )
                }
            }
        }
    }
    confirm?.let { feed ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text("Unfollow ${feed.displayTitle}?") },
            text = { Text("New posts stop arriving. Articles already saved stay in your library.") },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    scope.launch {
                        runCatching { graph.api.unsubscribe(feed.id) }
                            .onSuccess { feeds = feeds.orEmpty() - feed }
                            .onFailure { snackbar.showSnackbar(it.message ?: "The subscription could not be removed.") }
                    }
                }) { Text("Unfollow", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel") } },
        )
    }
}
