package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Article
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PlaylistAdd
import androidx.compose.material.icons.rounded.Podcasts
import androidx.compose.material.icons.rounded.RemoveCircleOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.playback.PlaybackConnection
import kotlinx.coroutines.launch

/** The listen queue, shared with the web app: play it through, reorder it, remove from it. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QueueScreen(graph: AppGraph, onBack: () -> Unit, bottomInset: Dp = 0.dp) {
    val context = LocalContext.current
    val resources = LocalResources.current
    // The queue and what plays, not each sentence read: the list isn't composed again as the voice reads.
    val listenState = graph.listen.states.collectAsStateWithLifecycle()
    val queue by remember { derivedStateOf { listenState.value.queue } }
    val playingKey by remember { derivedStateOf { listenState.value.track?.key } }
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var confirmClear by remember { mutableStateOf(false) }
    BackHandler(onBack = onBack)
    LaunchedEffect(graph) { graph.listen.refreshQueue() }

    fun change(action: suspend () -> List<QueueItem>) {
        scope.launch {
            runCatching { action() }.onSuccess(graph.listen::setQueue).onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_queue)) }
        }
    }

    fun play(item: QueueItem) {
        PlaybackConnection.ensure(context)
        graph.listen.playQueue(item)
    }

    Scaffold(
        modifier = Modifier.testTag("queue-screen"),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.queue_title)) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, stringResource(R.string.action_back)) } },
                actions = {
                    IconButton(onClick = { change { graph.library.api.enqueueUnread().second } }) { Icon(Icons.Rounded.PlaylistAdd, stringResource(R.string.queue_add_unread)) }
                    if (queue.isNotEmpty()) IconButton(onClick = { confirmClear = true }) { Icon(Icons.Rounded.DeleteSweep, stringResource(R.string.queue_clear)) }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        if (queue.isEmpty()) {
            Box(Modifier.padding(padding).fillMaxSize()) {
                EmptyState(Icons.Rounded.Podcasts, stringResource(R.string.queue_empty_title), stringResource(R.string.queue_empty_body), stringResource(R.string.queue_add_unread), onAction = {
                    change { graph.library.api.enqueueUnread().second }
                })
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(16.dp, 8.dp, 16.dp, 24.dp + bottomInset),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(padding).fillMaxSize().testTag("queue"),
            ) {
                item(key = "play") {
                    Button(onClick = { queue.firstOrNull()?.let(::play) }, modifier = Modifier.fillMaxWidth()) {
                        Icon(Icons.Rounded.PlayArrow, null)
                        Text("  ${stringResource(R.string.queue_play)}")
                    }
                }
                itemsIndexed(queue, key = { _, item -> item.id }) { index, item ->
                    val track = Track.of(item) ?: return@itemsIndexed
                    val playing = playingKey == track.key
                    QueueRow(
                        track = track,
                        playing = playing,
                        onPlay = { play(item) },
                        onUp = if (index > 0) ({ change { graph.library.api.moveQueueItem(item.id, index - 1) } }) else null,
                        onDown = if (index < queue.lastIndex) ({ change { graph.library.api.moveQueueItem(item.id, index + 1) } }) else null,
                        onRemove = { change { graph.library.dequeue(item) } },
                        modifier = Modifier.animateItem(),
                    )
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text(stringResource(R.string.queue_clear_title)) },
            text = { Text(stringResource(R.string.queue_clear_body)) },
            confirmButton = { TextButton(onClick = { confirmClear = false; change { graph.library.api.clearQueue(); emptyList() } }) { Text(stringResource(R.string.queue_clear_confirm)) } },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

@Composable
private fun QueueRow(track: Track, playing: Boolean, onPlay: () -> Unit, onUp: (() -> Unit)?, onDown: (() -> Unit)?, onRemove: () -> Unit, modifier: Modifier = Modifier) {
    Surface(
        onClick = onPlay,
        shape = MaterialTheme.shapes.large,
        color = if (playing) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(start = 16.dp, top = 8.dp, bottom = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(if (track is Track.Overview) Icons.Rounded.Podcasts else Icons.Rounded.Article, null)
            Column(Modifier.weight(1f).padding(horizontal = 14.dp)) {
                Text(track.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val detail = listOfNotNull(
                    track.subtitle.removePrefix("www.").takeIf { it.isNotBlank() },
                    (track as? Track.Article)?.resumeParagraph?.takeIf { it > 0 }?.let { stringResource(R.string.queue_from_paragraph, it + 1) },
                    if (playing) stringResource(R.string.queue_playing) else null,
                ).joinToString(" · ")
                if (detail.isNotEmpty()) Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            IconButton(onClick = { onUp?.invoke() }, enabled = onUp != null) { Icon(Icons.Rounded.KeyboardArrowUp, stringResource(R.string.queue_move_up)) }
            IconButton(onClick = { onDown?.invoke() }, enabled = onDown != null) { Icon(Icons.Rounded.KeyboardArrowDown, stringResource(R.string.queue_move_down)) }
            IconButton(onClick = onRemove) { Icon(Icons.Rounded.RemoveCircleOutline, stringResource(R.string.queue_remove)) }
        }
    }
}
