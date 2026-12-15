package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.RenderProcessGoneDetail
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.foundation.clickable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.Annotation
import com.vibewatch.wallaby.core.api.CitedSource
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.UsageEvent
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.reader.ArticleText
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.ReaderTint
import com.vibewatch.wallaby.core.reader.readerDocument
import com.vibewatch.wallaby.core.speech.NarrationStatus
import com.vibewatch.wallaby.core.studio.StudioCredits
import com.vibewatch.wallaby.core.studio.Translation
import com.vibewatch.wallaby.data.ReaderSettings
import com.vibewatch.wallaby.playback.PlaybackConnection
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * One saved article, in the web reader or as plain paragraphs (for highlighting and translations).
 * Listening goes through the app-wide session, so it carries on after leaving the article; while
 * this article is being read the sentence is marked and followed in the page. [onChanged] receives
 * the entry after archiving or starring, [onDeleted] after deletion, and [onOpenEntry] a cited article.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReaderScreen(
    entryId: String,
    graph: AppGraph,
    onBack: () -> Unit,
    onChanged: (Entry) -> Unit,
    onDeleted: (String) -> Unit,
    onOpenEntry: (String, Int?) -> Unit,
    startParagraph: Int? = null,
    /** The article listed after this one in the library it was opened from, to go on to. */
    next: Entry? = null,
    onNext: (String) -> Unit = {},
    /** How far the article was read, on leaving it, for the library to show. */
    onProgress: (Double) -> Unit = {},
) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val dark = isSystemInDarkTheme()
    val api = graph.api
    val library = graph.library
    val settings = remember { ReaderSettings(context) }
    var style by remember { mutableStateOf(settings.load()) }
    var entry by remember { mutableStateOf<Entry?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    var listenMenu by remember { mutableStateOf(false) }
    var typography by remember { mutableStateOf(false) }
    var studio by remember { mutableStateOf(false) }
    var highlightsOpen by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<Annotation?>(null) }
    var tagging by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var progress by remember { mutableDoubleStateOf(0.0) }
    var textMode by rememberSaveable { mutableStateOf(startParagraph != null) }
    var paragraphs by remember { mutableStateOf<List<String>?>(null) }
    var annotations by remember { mutableStateOf<List<Annotation>>(emptyList()) }
    var translation by remember { mutableStateOf<Translation?>(null) }
    var translating by remember { mutableStateOf(false) }
    var following by remember { mutableStateOf(true) }
    // Whether the reader has scrolled the article themselves, and a place to move to that came later.
    var scrolled by remember { mutableStateOf(false) }
    var jumpTo by remember { mutableStateOf<Double?>(null) }
    val textList = rememberLazyListState()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    // The session changes with every sentence read; the screen only follows what it shows, so it
    // isn't composed again a few times a minute while something else, or nothing on it, changes.
    val listenState = graph.listen.states.collectAsStateWithLifecycle()
    val listeningHere by remember(entryId) {
        derivedStateOf { listenState.value.let { (it.track as? Track.Article)?.entryId == entryId && it.narration.status != NarrationStatus.Idle } }
    }
    val readingParagraph by remember(entryId) {
        derivedStateOf { if (listeningHere) listenState.value.narration.takeIf { it.paragraphCount > 0 }?.paragraph else null }
    }
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    BackHandler(onBack = onBack)
    // A kept copy shows at once; the instance's copy replaces it when it answers, keeping the place.
    LaunchedEffect(entryId) {
        library.keptEntry(entryId)?.let { entry = it; progress = it.readingProgress }
        runCatching { library.entry(entryId) }
            .onSuccess { fresh ->
                // Read further on another device: go there, unless the reader has scrolled meanwhile.
                if (entry == null) progress = fresh.readingProgress
                else if (!scrolled && fresh.readingProgress > progress + 0.02 && fresh.readingProgress < 0.98) { progress = fresh.readingProgress; jumpTo = fresh.readingProgress }
                entry = fresh
            }
            .onFailure { if (entry == null) error = it.message ?: resources.getString(R.string.reader_error_article) }
        if (entry != null) graph.backend.usage(UsageEvent("opened", entryId))
    }
    LaunchedEffect(entryId, textMode) {
        if (!textMode || paragraphs != null) return@LaunchedEffect
        runCatching { library.paragraphs(entryId) }.onSuccess { paragraphs = it }.onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_text_view)) }
        annotations = runCatching { library.annotations(entryId) }.getOrDefault(emptyList())
        startParagraph?.let { textList.scrollToItem(it.coerceAtLeast(0)) }
        reportUnsynced(context, library, entryId, snackbar)
    }
    // Save progress while reading, at most every half minute (each save wakes the radio), and once more
    // on leaving. Between saves it waits for the reader to move on rather than waking to look, so an
    // article left open (the phone in a pocket, another app in front) costs nothing.
    LaunchedEffect(entryId) {
        var saved = -1.0
        while (true) {
            delay(30_000)
            val at = snapshotFlow { if (entry != null) progress else -1.0 }.first { it > saved + 0.02 }
            saved = at
            persist(graph, entryId, at)
        }
    }
    DisposableEffect(entryId) { onDispose { if (entry != null) { persist(graph, entryId, progress); onProgress(progress) } } }

    // Saves run in the graph's scope, so leaving the article straight away doesn't cancel them;
    // the screen only hears how they went.
    suspend fun <T> kept(work: suspend () -> T): T = graph.scope.async { work() }.await()

    fun change(update: suspend () -> Entry, message: String) {
        scope.launch {
            runCatching { kept { update() } }
                .onSuccess { updated -> entry = updated.copy(content = entry?.content); onChanged(updated); snackbar.showSnackbar(message) }
                .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_change)) }
        }
    }

    /** Archives [current] and opens [next] in its place. */
    fun archiveAndNext(current: Entry, next: Entry) {
        scope.launch {
            runCatching { kept { library.update(current, archived = true) } }
                .onSuccess { onChanged(it); onNext(next.id) }
                .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_change)) }
        }
    }

    // Read to the end with Archive articles read to the end on: archived once, saying so.
    var archivedAtEnd by remember { mutableStateOf(false) }
    // Scrolling moves [progress] every frame; the screen itself only cares where it crosses these.
    val atEnd by remember { derivedStateOf { progress > 0.97 } }
    val nearEnd by remember { derivedStateOf { progress > 0.92 } }
    LaunchedEffect(atEnd) {
        val current = entry ?: return@LaunchedEffect
        if (atEnd && !archivedAtEnd && !current.archived && settings.archiveRead) {
            archivedAtEnd = true
            change({ library.update(current, archived = true) }, resources.getString(R.string.reader_archived_at_end))
        }
    }

    fun listen(from: Int?) {
        val current = entry ?: return
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            // For the playback controls in the notification; listening works without it too.
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        PlaybackConnection.ensure(context)
        following = true
        graph.listen.play(Track.Article(current.id, current.displayTitle, current.domain, current.previewImage, current.listenParagraph), from)
    }

    fun translate() {
        if (translating) return
        translating = true
        scope.launch {
            try {
                val language = graph.preferences.value?.translationLanguage ?: graph.loadPreferences()?.translationLanguage
                var artifact = api.requestArtifact("translation", entryId = entryId, language = language)
                var wait = 2_000L
                // Soon at first, then less often: a long translation needn't be asked about every two seconds.
                while (artifact.pending) { delay(wait); wait = (wait * 3 / 2).coerceAtMost(15_000); artifact = api.artifact(artifact.id) }
                translation = Translation.of(artifact) ?: throw WallabyException(artifact.error ?: resources.getString(R.string.reader_error_translation))
                textMode = true
            } catch (problem: WallabyException) {
                snackbar.showSnackbar(if (problem.code == "plan_required") resources.getString(R.string.reader_translation_plan) else problem.message ?: resources.getString(R.string.reader_error_translation))
            } finally {
                translating = false
            }
        }
    }

    fun highlight(paragraph: Int, range: IntRange) {
        val texts = paragraphs ?: return
        val selection = ArticleText.selection(texts, paragraph, range) ?: return
        scope.launch {
            runCatching { kept { library.highlight(entryId, selection) } }
                .onSuccess { annotations = annotations + it; snackbar.showSnackbar(resources.getString(if (it.id.startsWith("local-")) R.string.reader_highlighted_offline else R.string.reader_highlighted)) }
                .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_highlight)) }
        }
    }

    Scaffold(
        // Which article is open, for tests and accessibility tools.
        modifier = Modifier.testTag("reader-$entryId"),
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        Text(entry?.domain?.removePrefix("www.").orEmpty(), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    },
                    navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, stringResource(R.string.action_back)) } },
                    actions = {
                        val current = entry ?: return@TopAppBar
                        if (!listeningHere) Box {
                            IconButton(onClick = { if ((current.listenParagraph ?: 0) > 0) listenMenu = true else listen(0) }) { Icon(Icons.Rounded.Headphones, stringResource(R.string.reader_listen)) }
                            DropdownMenu(expanded = listenMenu, onDismissRequest = { listenMenu = false }) {
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_continue_from_paragraph, (current.listenParagraph ?: 0) + 1)) }, onClick = { listenMenu = false; listen(current.listenParagraph) })
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_start_from_beginning)) }, onClick = { listenMenu = false; listen(0) })
                            }
                        }
                        IconButton(onClick = { studio = true }) { Icon(Icons.Rounded.AutoAwesome, stringResource(R.string.reader_studio)) }
                        IconButton(onClick = { textMode = !textMode }) { Icon(if (textMode) Icons.Rounded.Article else Icons.Rounded.Notes, stringResource(if (textMode) R.string.reader_show_page else R.string.reader_show_text)) }
                        Box {
                            IconButton(onClick = { menu = true }) { Icon(Icons.Rounded.MoreVert, stringResource(R.string.action_more)) }
                            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                next?.let { following ->
                                    DropdownMenuItem(text = { Text(stringResource(R.string.reader_archive_and_next)) }, leadingIcon = { Icon(Icons.AutoMirrored.Rounded.ArrowForward, null) }, onClick = { menu = false; archiveAndNext(current, following) })
                                }
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_text_settings)) }, leadingIcon = { Icon(Icons.Rounded.TextFields, null) }, onClick = { menu = false; typography = true })
                                DropdownMenuItem(text = { Text(stringResource(if (current.tags.isEmpty()) R.string.reader_add_tags else R.string.reader_tags)) }, leadingIcon = { Icon(Icons.Rounded.Sell, null) }, onClick = { menu = false; tagging = true })
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_highlights)) }, leadingIcon = { Icon(Icons.Rounded.BorderColor, null) }, onClick = {
                                    menu = false
                                    highlightsOpen = true
                                    scope.launch { annotations = runCatching { library.annotations(entryId) }.getOrDefault(annotations) }
                                })
                                DropdownMenuItem(
                                    text = { Text(if (translating) stringResource(R.string.reader_translating) else if (translation != null) stringResource(R.string.reader_hide_translation) else StudioCredits.translation(current.readingTime * 1_200).let { pluralStringResource(R.plurals.reader_translate, it, it) }) },
                                    leadingIcon = { Icon(Icons.Rounded.Translate, null) },
                                    onClick = { menu = false; if (translation != null) translation = null else translate() },
                                )
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_add_to_queue)) }, leadingIcon = { Icon(Icons.Rounded.QueueMusic, null) }, onClick = {
                                    menu = false
                                    scope.launch { runCatching { kept { library.enqueue(current) } }.onSuccess { graph.listen.setQueue(it); snackbar.showSnackbar(resources.getString(R.string.reader_added_to_queue)) }.onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_queue)) } }
                                })
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_share)) }, leadingIcon = { Icon(Icons.Rounded.Share, null) }, onClick = { menu = false; share(context, current) })
                                DropdownMenuItem(text = { Text(stringResource(R.string.reader_open_original)) }, leadingIcon = { Icon(Icons.Rounded.OpenInBrowser, null) }, onClick = { menu = false; openInBrowser(context, current.url) })
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.action_delete), color = MaterialTheme.colorScheme.error) },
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
                    val texts = paragraphs
                    if (textMode && texts != null) {
                        val shown = remember(texts, annotations, translation) { ArticleText.paragraphs(texts, annotations, translation?.paragraphs) }
                        ArticleTextView(
                            paragraphs = shown,
                            style = style,
                            reading = readingParagraph,
                            words = graph.narrator.words,
                            list = textList,
                            following = following,
                            onHighlight = ::highlight,
                        )
                    } else if (textMode) {
                        CircularProgressIndicator(strokeWidth = 3.dp)
                    } else {
                        // A new style, or newer text from the instance, re-sets the article, keeping the reader's place.
                        key(style, current.content) {
                            val resumeAt = remember { Snapshot.withoutReadObservation { progress } }
                            val sentence by remember {
                                derivedStateOf { if (listeningHere && following) listenState.value.narration.let { ArticleText.findableSentence(it.text, it.sentence) } else null }
                            }
                            ArticleView(current, api.baseUrl, dark, style, initialProgress = resumeAt, jumpTo = jumpTo, follow = sentence, onManualScroll = { scrolled = true; if (listeningHere) following = false }) { progress = it }
                        }
                    }
                    if (listeningHere) {
                        ListenPanel(
                            states = listenState,
                            session = graph.listen,
                            onVoice = { graph.narrator.setVoice(it); graph.listenSettings.save(graph.narrator.state.voicePreference, graph.narrator.state.speed) },
                            onSpeed = { graph.narrator.setSpeed(it); graph.listenSettings.save(graph.narrator.state.voicePreference, it) },
                            onClose = graph.listen::stop,
                            onFollow = if (following) null else ({ following = true }),
                            modifier = Modifier.align(Alignment.BottomCenter),
                        )
                    } else ActionPill(
                        entry = current,
                        finished = nearEnd,
                        next = next,
                        onArchiveAndNext = { next?.let { archiveAndNext(current, it) } },
                        onStar = { change({ library.update(current, starred = !current.starred) }, resources.getString(if (current.starred) R.string.reader_star_removed else R.string.state_starred)) },
                        onArchive = { change({ library.update(current, archived = !current.archived) }, resources.getString(if (current.archived) R.string.reader_marked_unread else R.string.reader_archived)) },
                        onOriginal = { openInBrowser(context, current.url) },
                        modifier = Modifier.align(Alignment.BottomCenter),
                    )
                }
                error != null -> EmptyState(Icons.Rounded.ErrorOutline, stringResource(R.string.reader_error_title), error!!, stringResource(R.string.reader_back_to_library), onBack)
                else -> CircularProgressIndicator(strokeWidth = 3.dp)
            }
        }
    }

    if (typography) {
        TypographySheet(style, onDismiss = { typography = false }) { style = it; settings.save(it) }
    }

    if (studio) {
        StudioSheet(graph, entryId, entry?.displayTitle.orEmpty(), onDismiss = { studio = false }) { source: CitedSource ->
            studio = false
            if (source.entryId == entryId) {
                textMode = true
                source.paragraph?.let { index -> scope.launch { delay(300); textList.animateScrollToItem(index) } }
            } else {
                onOpenEntry(source.entryId, source.paragraph)
            }
        }
    }

    if (highlightsOpen) {
        HighlightsSheet(
            annotations = annotations,
            onDismiss = { highlightsOpen = false },
            onOpen = { annotation ->
                highlightsOpen = false
                textMode = true
                annotation.anchors.firstOrNull()?.let { anchor -> scope.launch { delay(300); textList.animateScrollToItem(anchor.paragraph) } }
            },
            onEdit = { annotation -> editing = annotation },
            onDelete = { annotation ->
                scope.launch {
                    runCatching { kept { library.deleteAnnotation(annotation) } }.onSuccess { annotations = annotations - annotation }.onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_remove_highlight)) }
                }
            },
        )
    }

    val tagged = entry
    if (tagging && tagged != null) {
        TagEditorSheet(tagged.displayTitle, tagged.tags, library, onDismiss = { tagging = false }) { tags ->
            tagging = false
            change({ library.setTags(tagged, tags) }, if (tags.isEmpty()) resources.getString(R.string.reader_tags_removed) else resources.getString(R.string.reader_tagged, tags.joinToString(" ") { "#$it" }))
        }
    }

    editing?.let { annotation ->
        var note by remember(annotation.id) { mutableStateOf(annotation.note.orEmpty()) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text(stringResource(R.string.reader_note)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(stringResource(R.string.reader_quote, annotation.quote), maxLines = 3, overflow = TextOverflow.Ellipsis, fontFamily = FontFamily.Serif, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedTextField(note, { note = it }, label = { Text(stringResource(R.string.reader_your_note)) }, modifier = Modifier.fillMaxWidth().testTag("note-field"), minLines = 2)
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    editing = null
                    scope.launch {
                        runCatching { kept { library.editNote(annotation, note) } }
                            .onSuccess { edited -> annotations = annotations.map { if (it.id == annotation.id) edited else it } }
                            .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_note)) }
                    }
                }) { Text(stringResource(R.string.action_save)) }
            },
            dismissButton = { TextButton(onClick = { editing = null }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            icon = { Icon(Icons.Rounded.DeleteOutline, null) },
            title = { Text(stringResource(R.string.reader_delete_title)) },
            text = { Text(stringResource(R.string.reader_delete_body)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        runCatching { kept { library.delete(entryId) } }
                            .onSuccess { entry = null; onDeleted(entryId) }
                            .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.reader_error_delete)) }
                    }
                }) { Text(stringResource(R.string.action_delete), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

/**
 * Tells the reader about highlights made offline that could not be saved because the article's
 * text changed meanwhile, and offers to copy their words.
 */
private suspend fun reportUnsynced(context: Context, library: com.vibewatch.wallaby.core.offline.Library, entryId: String, snackbar: SnackbarHostState) {
    val quotes = library.unsyncedHighlights(entryId)
    if (quotes.isEmpty()) return
    library.dismissUnsyncedHighlights(entryId)
    val message = context.resources.getQuantityString(R.plurals.reader_unsynced_highlights, quotes.size, quotes.size)
    if (snackbar.showSnackbar(message, actionLabel = context.getString(R.string.reader_copy), duration = SnackbarDuration.Long) == SnackbarResult.ActionPerformed) {
        val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText(context.getString(R.string.reader_highlights), quotes.joinToString("\n\n") { context.getString(R.string.reader_quote, it) }))
    }
}

/** Saves reading progress from the app-wide scope, so leaving the article does not cancel it. */
private fun persist(graph: AppGraph, entryId: String, progress: Double) {
    graph.scope.launch { runCatching { graph.library.progress(entryId, progress) } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HighlightsSheet(annotations: List<Annotation>, onDismiss: () -> Unit, onOpen: (Annotation) -> Unit, onEdit: (Annotation) -> Unit, onDelete: (Annotation) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(bottom = 24.dp).navigationBarsPadding()) {
            Text(stringResource(R.string.reader_highlights), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            if (annotations.isEmpty()) {
                Text(stringResource(R.string.reader_highlights_empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp))
            }
            LazyColumn {
                items(annotations, key = { it.id }) { annotation ->
                    ListItem(
                        headlineContent = { Text(stringResource(R.string.reader_quote, annotation.quote), maxLines = 3, overflow = TextOverflow.Ellipsis, fontFamily = FontFamily.Serif) },
                        supportingContent = if (annotation.note == null && !annotation.detached) null else ({
                            Column {
                                annotation.note?.let { Text(it) }
                                if (annotation.detached) Text(stringResource(R.string.reader_highlight_detached), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }),
                        trailingContent = {
                            Row {
                                IconButton(onClick = { onEdit(annotation) }) { Icon(Icons.Rounded.EditNote, stringResource(if (annotation.note == null) R.string.reader_add_note else R.string.reader_edit_note)) }
                                IconButton(onClick = { onDelete(annotation) }) { Icon(Icons.Rounded.DeleteOutline, stringResource(R.string.reader_remove_highlight)) }
                            }
                        },
                        modifier = Modifier.clickable { onOpen(annotation) },
                    )
                }
            }
        }
    }
}

/** Star, archive, and the original page, floating over the article; archiving is offered prominently near the end. */
@Composable
private fun ActionPill(entry: Entry, finished: Boolean, next: Entry?, onArchiveAndNext: () -> Unit, onStar: () -> Unit, onArchive: () -> Unit, onOriginal: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // At the end of the article: archive it and go straight on to the next in the list.
        if (finished && next != null) {
            Surface(
                onClick = onArchiveAndNext,
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.primaryContainer,
                shadowElevation = 6.dp,
                modifier = Modifier.padding(horizontal = 24.dp).testTag("archive-next"),
            ) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f, fill = false)) {
                        Text(stringResource(if (entry.archived) R.string.reader_next else R.string.reader_archive_and_next), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                        Text(
                            next.displayTitle + (next.lengthLabel?.let { " · $it" } ?: ""),
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Icon(Icons.AutoMirrored.Rounded.ArrowForward, null)
                }
            }
        }
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.inverseSurface,
            contentColor = MaterialTheme.colorScheme.inverseOnSurface,
            shadowElevation = 8.dp,
            modifier = Modifier.navigationBarsPadding().padding(bottom = 16.dp),
        ) {
            Row(Modifier.padding(horizontal = 6.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onStar) {
                    Icon(if (entry.starred) Icons.Rounded.Star else Icons.Rounded.StarBorder, stringResource(if (entry.starred) R.string.action_remove_star else R.string.action_star), tint = if (entry.starred) Ochre else MaterialTheme.colorScheme.inverseOnSurface)
                }
                val highlight = finished && !entry.archived
                val container by animateColorAsState(if (highlight) MaterialTheme.colorScheme.inversePrimary else MaterialTheme.colorScheme.inverseSurface, label = "archive")
                Surface(onClick = onArchive, shape = CircleShape, color = container, contentColor = if (highlight) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.inverseOnSurface) {
                    Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (entry.archived) Icons.Rounded.Unarchive else Icons.Rounded.Archive, null, Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(if (entry.archived) R.string.action_mark_unread else if (highlight) R.string.reader_finished_archive else R.string.action_archive), fontWeight = FontWeight.SemiBold)
                    }
                }
                IconButton(onClick = onOriginal) { Icon(Icons.Rounded.OpenInBrowser, stringResource(R.string.reader_open_original)) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TypographySheet(style: ReaderStyle, onDismiss: () -> Unit, onChange: (ReaderStyle) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 32.dp).navigationBarsPadding().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            Text(stringResource(R.string.reader_typography_title), style = MaterialTheme.typography.headlineSmall)
            val sizeLabel = stringResource(R.string.reader_text_size)
            val sizeValue = pluralStringResource(R.plurals.reader_text_size_value, style.fontSize, style.fontSize)
            SettingLabel(sizeLabel, "${style.fontSize}")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("A", fontSize = 14.sp, fontFamily = FontFamily.Serif)
                Slider(
                    value = style.fontSize.toFloat(),
                    onValueChange = { onChange(style.copy(fontSize = it.toInt())) },
                    valueRange = ReaderStyle.sizes.first.toFloat()..ReaderStyle.sizes.last.toFloat(),
                    steps = ReaderStyle.sizes.last - ReaderStyle.sizes.first - 1,
                    modifier = Modifier.weight(1f).padding(horizontal = 12.dp).semantics { contentDescription = sizeLabel; stateDescription = sizeValue },
                )
                Text("A", fontSize = 24.sp, fontFamily = FontFamily.Serif)
            }
            SettingLabel(stringResource(R.string.reader_typeface), null)
            Choice(listOf(stringResource(R.string.reader_typeface_serif) to FontFamily.Serif, stringResource(R.string.reader_typeface_sans) to FontFamily.SansSerif), selected = if (style.serif) 0 else 1) { onChange(style.copy(serif = it == 0)) }
            SettingLabel(stringResource(R.string.reader_line_spacing), null)
            Choice(listOf(stringResource(R.string.reader_line_compact) to null, stringResource(R.string.reader_line_comfortable) to null, stringResource(R.string.reader_line_airy) to null, stringResource(R.string.reader_spacing_widest) to null), selected = ReaderStyle.lineHeights.indexOf(style.lineHeight).coerceAtLeast(0)) {
                onChange(style.copy(lineHeight = ReaderStyle.lineHeights[it]))
            }
            SettingLabel(stringResource(R.string.reader_letter_spacing), null)
            Choice(listOf(stringResource(R.string.reader_letter_normal) to null, stringResource(R.string.reader_letter_wide) to null, stringResource(R.string.reader_letter_wider) to null, stringResource(R.string.reader_spacing_widest) to null), selected = ReaderStyle.letterSpacings.indexOf(style.letterSpacing).coerceAtLeast(0)) {
                onChange(style.copy(letterSpacing = ReaderStyle.letterSpacings[it]))
            }
            SettingLabel(stringResource(R.string.reader_background_tint), null)
            Choice(ReaderTint.entries.map { it.label to null }, selected = style.tint.ordinal) { onChange(style.copy(tint = ReaderTint.entries[it])) }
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
private fun ArticleView(
    entry: Entry,
    baseUrl: String,
    dark: Boolean,
    style: ReaderStyle,
    initialProgress: Double,
    jumpTo: Double?,
    follow: String?,
    onManualScroll: () -> Unit,
    onProgress: (Double) -> Unit,
) {
    val context = LocalContext.current
    var view by remember { mutableStateOf<WebView?>(null) }
    // The sentence being read is found and marked with the WebView's own find-in-page, which also
    // scrolls to it: no JavaScript needed, so the reader's sandbox stays as it is.
    LaunchedEffect(view, follow) {
        val web = view ?: return@LaunchedEffect
        if (follow == null) web.clearMatches() else web.findAllAsync(follow)
    }
    // The system can stop the WebView's renderer (to free memory, or after an update); the article is
    // then shown again in a new WebView instead of a blank page or the app closing.
    var renderers by remember { mutableIntStateOf(0) }
    // Where the article should be until the reader scrolls: images that load late make it taller, so
    // the place is set again a few times after the page loads.
    val place = remember { Place(initialProgress) }
    LaunchedEffect(jumpTo) {
        if (jumpTo == null || place.scrolled) return@LaunchedEffect
        place.target = jumpTo
        view?.let { place.restore(it) }
    }
    key(renderers) {
    AndroidView(
        modifier = Modifier.fillMaxSize().testTag("article"),
        onRelease = { it.destroy() },
        factory = { viewContext ->
            WebView(viewContext).apply {
                settings.javaScriptEnabled = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.domStorageEnabled = false
                // Images come from the cache when offline.
                settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                webViewClient = object : WebViewClient() {
                    // Links leave the reading view for the browser instead of navigating inside it.
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val url = request.url
                        // A footnote or a heading in the article moves there inside the reader (the WebView
                        // does that itself, without asking); anything else opens in the browser.
                        if (url.fragment != null && url.toString().substringBefore('#') == "$baseUrl/") return false
                        if (url.scheme == "http" || url.scheme == "https") openInBrowser(context, url.toString())
                        return true
                    }

                    override fun onPageFinished(view: WebView, url: String?) {
                        // Only the article's first load: following a footnote finishes a "page" too.
                        if (place.loaded) return
                        place.loaded = true
                        for (delay in longArrayOf(250, 800, 2_000)) view.postDelayed({ place.restore(view) }, delay)
                    }

                    override fun onRenderProcessGone(gone: WebView, detail: RenderProcessGoneDetail): Boolean {
                        if (view === gone) view = null
                        renderers += 1
                        return true
                    }
                }
                setOnScrollChangeListener { view, _, scrollY, _, _ ->
                    val height = scrollableHeight(view as WebView)
                    if (height > 0) place.reported((scrollY.toDouble() / height).coerceIn(0.0, 1.0))?.let(onProgress)
                }
                // A drag means the reader is looking elsewhere: stop following the voice until asked.
                setOnTouchListener { touched, event ->
                    if (event.actionMasked == android.view.MotionEvent.ACTION_MOVE) { place.scrolled = true; onManualScroll() }
                    if (event.actionMasked == android.view.MotionEvent.ACTION_UP) touched.performClick()
                    false
                }
                // Relative URLs, such as images Wallaby stored locally under /media/, resolve against the instance.
                loadDataWithBaseURL("$baseUrl/", readerDocument(entry, dark, style), "text/html", "utf-8", null)
                view = this
            }
        },
    )
    }
}

/**
 * The reader's place in an article: where to restore it to until they scroll, and what counts as read.
 * A jump (a footnote or heading link, in one step) doesn't count: the place before it does, until the
 * reader is back near it, so a footnote at the end doesn't finish the article.
 */
private class Place(var target: Double) {
    var scrolled = false
    var loaded = false
    private var restoring = false
    private var last = 0.0
    private var jumpedFrom: Double? = null
    private var reported = target

    fun restore(view: WebView) {
        if (scrolled || target <= 0.0 || target >= 0.98) return
        val height = scrollableHeight(view)
        if (height <= 0) return
        restoring = true
        try { view.scrollTo(0, (height * target).toInt()) } finally { restoring = false }
    }

    /** The place to report for a scroll to [fraction], or null to report nothing. */
    fun reported(fraction: Double): Double? {
        val previous = last
        last = fraction
        if (!restoring && jumpedFrom == null && kotlin.math.abs(fraction - previous) > JUMP) { jumpedFrom = reported; scrolled = true }
        jumpedFrom?.let { from ->
            if (kotlin.math.abs(fraction - from) > 0.1) return null
            jumpedFrom = null
        }
        reported = fraction
        return fraction
    }

    private companion object {
        /** More of the article than one scroll step covers when reading or flinging. */
        const val JUMP = 0.2
    }
}

private fun scrollableHeight(view: WebView): Int = (view.contentHeight * view.resources.displayMetrics.density - view.height).toInt()

private fun share(context: Context, entry: Entry) {
    val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, entry.title).putExtra(Intent.EXTRA_TEXT, entry.url)
    context.startActivity(Intent.createChooser(intent, null))
}

fun openInBrowser(context: Context, url: String) {
    CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, url.toUri())
}
