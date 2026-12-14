package com.vibewatch.wallaby.ui

import android.content.Context
import android.content.Intent
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material.icons.rounded.TextFields
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Slider
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.data.ListenSettings
import com.vibewatch.wallaby.data.ReaderSettings
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.readerDocument
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.speech.AudioTrackPlayer
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.speech.Narrator
import com.vibewatch.wallaby.speech.VoiceModel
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
    val settings = remember { ReaderSettings(context) }
    var style by remember { mutableStateOf(settings.load()) }
    var entry by remember { mutableStateOf<Entry?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    var typography by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var progress by remember { mutableDoubleStateOf(0.0) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var listening by remember { mutableStateOf(false) }
    val listenSettings = remember { ListenSettings(context) }
    val narrator = remember(entryId) {
        Narrator(
            scope,
            plans = { voice, from -> api.speech(entryId, voice, from) },
            model = { VoiceModel.get(context) },
            player = AudioTrackPlayer(),
            voice = NarrationVoice.of(listenSettings.voice),
            speed = listenSettings.speed,
        )
    }
    DisposableEffect(narrator) { onDispose { narrator.release() } }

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
            Column {
                TopAppBar(
                    title = {
                        Text(
                            entry?.domain?.removePrefix("www.").orEmpty(),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") } },
                    actions = {
                        val current = entry ?: return@TopAppBar
                        if (!listening) IconButton(onClick = { listening = true; narrator.start(0) }) { Icon(Icons.Rounded.Headphones, "Listen") }
                        IconButton(onClick = { typography = true }) { Icon(Icons.Rounded.TextFields, "Text settings") }
                        IconButton(onClick = { share(context, current) }) { Icon(Icons.Rounded.Share, "Share") }
                        Box {
                            IconButton(onClick = { menu = true }) { Icon(Icons.Rounded.MoreVert, "More") }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                DropdownMenuItem(text = { Text("Open original") }, leadingIcon = { Icon(Icons.Rounded.OpenInBrowser, null) }, onClick = { menu = false; openInBrowser(context, current.url) })
                                DropdownMenuItem(
                                    text = { Text("Delete", color = MaterialTheme.colorScheme.error) },
                                    leadingIcon = { Icon(Icons.Rounded.DeleteOutline, null, tint = MaterialTheme.colorScheme.error) },
                                    onClick = { menu = false; confirmDelete = true },
                                )
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                )
                LinearProgressIndicator(
                    progress = { if (entry == null) 0f else progress.toFloat() },
                    modifier = Modifier.fillMaxWidth().height(3.dp),
                    trackColor = MaterialTheme.colorScheme.background,
                    strokeCap = StrokeCap.Butt,
                    gapSize = 0.dp,
                    drawStopIndicator = {},
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbar, Modifier.padding(bottom = 72.dp)) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) {
            val current = entry
            when {
                current != null -> {
                    // A new style re-sets the article, keeping the reader's place.
                    key(style) {
                        val resumeAt = remember { progress }
                        ArticleView(current, api, dark, style, initialProgress = resumeAt) { progress = it }
                    }
                    if (listening) {
                        val state by narrator.states.collectAsState()
                        ListenPanel(
                            state = state,
                            onToggle = narrator::toggle,
                            onPrevious = narrator::previous,
                            onNext = narrator::next,
                            onVoice = { narrator.setVoice(it); listenSettings.save(it.id, narrator.state.speed) },
                            onSpeed = { narrator.setSpeed(it); listenSettings.save(narrator.state.voice.id, it) },
                            onClose = { narrator.stop(); listening = false },
                            modifier = Modifier.align(Alignment.BottomCenter),
                        )
                    } else ActionPill(
                        entry = current,
                        finished = progress > 0.92,
                        onStar = { change({ api.update(current.id, starred = !current.starred) }, if (current.starred) "Removed from favorites" else "Added to favorites") },
                        onArchive = {
                            change({ api.update(current.id, archived = !current.archived) }, if (current.archived) "Moved back to Unread" else "Archived. Nicely done.")
                        },
                        onOriginal = { openInBrowser(context, current.url) },
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
                error != null -> EmptyState(Icons.Rounded.ErrorOutline, "This article didn’t open", error!!, "Back to the library", onBack)
                else -> CircularProgressIndicator(strokeWidth = 3.dp)
            }
        }
    }

    if (typography) {
        TypographySheet(style, onDismiss = { typography = false }) { style = it; settings.save(it) }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            icon = { Icon(Icons.Rounded.DeleteOutline, null) },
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

/** Star, archive, and the original page, floating over the article; archiving is offered prominently near the end. */
@Composable
private fun ActionPill(entry: Entry, finished: Boolean, onStar: () -> Unit, onArchive: () -> Unit, onOriginal: () -> Unit, modifier: Modifier = Modifier) {
    Box(modifier) {
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.inverseSurface,
            contentColor = MaterialTheme.colorScheme.inverseOnSurface,
            shadowElevation = 8.dp,
            modifier = Modifier.navigationBarsPadding().padding(bottom = 16.dp),
        ) {
            Row(Modifier.padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onStar) {
                    Icon(if (entry.starred) Icons.Rounded.Star else Icons.Rounded.StarBorder, if (entry.starred) "Remove star" else "Star", tint = if (entry.starred) Ochre else MaterialTheme.colorScheme.inverseOnSurface)
                }
                val highlight = finished && !entry.archived
                val container by animateColorAsState(if (highlight) MaterialTheme.colorScheme.inversePrimary else MaterialTheme.colorScheme.inverseSurface, label = "archive")
                Surface(onClick = onArchive, shape = CircleShape, color = container, contentColor = if (highlight) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.inverseOnSurface) {
                    Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (entry.archived) Icons.Rounded.Unarchive else Icons.Rounded.Archive, null, Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(if (entry.archived) "Mark unread" else if (highlight) "Finished · Archive" else "Archive", fontWeight = FontWeight.SemiBold)
                    }
                }
                IconButton(onClick = onOriginal) { Icon(Icons.Rounded.OpenInBrowser, "Open original") }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TypographySheet(style: ReaderStyle, onDismiss: () -> Unit, onChange: (ReaderStyle) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 32.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Text("Reading", style = MaterialTheme.typography.headlineSmall)
            SettingLabel("Text size", "${style.fontSize}")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("A", fontSize = 14.sp, fontFamily = FontFamily.Serif)
                Slider(
                    value = style.fontSize.toFloat(),
                    onValueChange = { onChange(style.copy(fontSize = it.toInt())) },
                    valueRange = ReaderStyle.sizes.first.toFloat()..ReaderStyle.sizes.last.toFloat(),
                    steps = ReaderStyle.sizes.last - ReaderStyle.sizes.first - 1,
                    modifier = Modifier.weight(1f).padding(horizontal = 12.dp),
                )
                Text("A", fontSize = 24.sp, fontFamily = FontFamily.Serif)
            }
            SettingLabel("Typeface", null)
            Choice(listOf("Serif" to FontFamily.Serif, "Sans" to FontFamily.SansSerif), selected = if (style.serif) 0 else 1) { onChange(style.copy(serif = it == 0)) }
            SettingLabel("Line spacing", null)
            Choice(listOf("Compact" to null, "Comfortable" to null, "Airy" to null), selected = ReaderStyle.lineHeights.indexOf(style.lineHeight).coerceAtLeast(0)) {
                onChange(style.copy(lineHeight = ReaderStyle.lineHeights[it]))
            }
        }
    }
}

@Composable
private fun SettingLabel(text: String, value: String?) {
    Row(Modifier.fillMaxWidth()) {
        Text(text.uppercase(), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        if (value != null) Text(value, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Choice(options: List<Pair<String, FontFamily?>>, selected: Int, onSelect: (Int) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        options.forEachIndexed { index, (label, family) ->
            SegmentedButton(
                selected = index == selected,
                onClick = { onSelect(index) },
                shape = SegmentedButtonDefaults.itemShape(index, options.size),
                icon = {},
            ) { Text(label, fontFamily = family) }
        }
    }
}

@Composable
private fun ArticleView(entry: Entry, api: WallabyApi, dark: Boolean, style: ReaderStyle, initialProgress: Double, onProgress: (Double) -> Unit) {
    val context = LocalContext.current
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag("article"),
        factory = { viewContext ->
            WebView(viewContext).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                webViewClient = object : WebViewClient() {
                    // Links leave the reading view for the browser instead of navigating inside it.
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url
                        if (url.scheme == "http" || url.scheme == "https") openInBrowser(context, url.toString())
                        return true
                    }

                    override fun onPageFinished(view: WebView, url: String?) {
                        if (initialProgress > 0.0 && initialProgress < 0.98) view.postDelayed({ view.scrollTo(0, (scrollableHeight(view) * initialProgress).toInt()) }, 250)
                    }
                }
                setOnScrollChangeListener { view, _, scrollY, _, _ ->
                    val height = scrollableHeight(view as WebView)
                    if (height > 0) onProgress((scrollY.toDouble() / height).coerceIn(0.0, 1.0))
                }
                // Relative URLs, such as images Wallaby stored locally under /media/, resolve against the instance.
                loadDataWithBaseURL("${api.baseUrl}/", readerDocument(entry, dark, style), "text/html", "utf-8", null)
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
