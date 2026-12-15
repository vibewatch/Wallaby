package com.vibewatch.wallaby.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PlaylistAdd
import androidx.compose.material.icons.rounded.Podcasts
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SecondaryTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.AiStatus
import com.vibewatch.wallaby.core.api.Artifact
import com.vibewatch.wallaby.core.api.AskTarget
import com.vibewatch.wallaby.core.api.CitedSource
import com.vibewatch.wallaby.core.api.ThreadMessage
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.studio.StudioCredits
import com.vibewatch.wallaby.core.studio.Summary
import com.vibewatch.wallaby.playback.PlaybackConnection
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Studio on the phone: the article's summary, questions answered from it with citations, and
 * audio overviews to listen to or queue. Plans and payment stay on the web; this only explains them.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun StudioSheet(graph: AppGraph, entryId: String, title: String, onDismiss: () -> Unit, onCitation: (CitedSource) -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var tab by remember { mutableIntStateOf(0) }
    var status by remember { mutableStateOf<AiStatus?>(null) }
    val scope = rememberCoroutineScope()
    // Credits change with every summary, answer, and overview, so the count is read again after each.
    fun refreshStatus() { scope.launch { runCatching { graph.api.aiStatus() }.onSuccess { status = it } } }
    LaunchedEffect(entryId) { status = runCatching { graph.api.aiStatus() }.getOrNull() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxHeight(0.92f).navigationBarsPadding().imePadding()) {
            Row(Modifier.padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.AutoAwesome, null, tint = MaterialTheme.colorScheme.primary)
                Text("  ${stringResource(R.string.studio_title)}", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                status?.let { Text(pluralStringResource(R.plurals.studio_credits_left, it.credits.left, it.credits.left), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            SecondaryTabRow(selectedTabIndex = tab, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
                listOf(stringResource(R.string.studio_tab_summary), stringResource(R.string.studio_tab_ask), stringResource(R.string.studio_tab_overview)).forEachIndexed { index, label -> Tab(selected = tab == index, onClick = { tab = index }, text = { Text(label) }) }
            }
            when (tab) {
                0 -> SummaryTab(graph, entryId, status, ::refreshStatus) { question -> tab = 1; pendingQuestion = question }
                1 -> AskTab(graph, AskTarget.Article(entryId), status, onCitation, ::refreshStatus)
                else -> OverviewTab(graph, entryId, title, status, ::refreshStatus)
            }
        }
    }
}

/**
 * Questions about the whole library, or the articles with [tag], answered with citations to the
 * paragraphs they come from. [onCitation] opens the cited article there.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryAskSheet(graph: AppGraph, tag: String?, offline: Boolean, onDismiss: () -> Unit, onCitation: (CitedSource) -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var status by remember { mutableStateOf<AiStatus?>(null) }
    // Bumped to start a new conversation once the old one is cleared.
    var conversation by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val target = AskTarget.Library(tag)
    fun refreshStatus() { scope.launch { runCatching { graph.api.aiStatus() }.onSuccess { status = it } } }
    LaunchedEffect(Unit) { if (!offline) status = runCatching { graph.api.aiStatus() }.getOrNull() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxHeight(0.92f).navigationBarsPadding().imePadding()) {
            Row(Modifier.padding(start = 24.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.AutoAwesome, null, tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(stringResource(R.string.studio_ask_library), style = MaterialTheme.typography.titleLarge)
                    Text(
                        listOfNotNull(tag?.let { stringResource(R.string.studio_articles_tagged, it) } ?: stringResource(R.string.studio_everything_saved), status?.let { pluralStringResource(R.plurals.studio_credits_left, it.credits.left, it.credits.left) }).joinToString(" · "),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (!offline) TextButton(onClick = { scope.launch { runCatching { graph.api.clearThread(target) }.onSuccess { conversation++ } } }) { Text(stringResource(R.string.studio_clear)) }
            }
            if (offline) {
                Text(
                    stringResource(R.string.studio_offline),
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.padding(24.dp),
                )
            } else {
                androidx.compose.runtime.key(conversation) { AskTab(graph, target, status, onCitation, ::refreshStatus) }
            }
        }
    }
}

/** A question picked from the summary, asked when the Ask tab opens. */
private var pendingQuestion: String? = null

@Composable
private fun PlanNotice(feature: String, status: AiStatus?, graph: AppGraph): Boolean {
    val context = LocalContext.current
    val access = status?.features?.get(feature) ?: return false
    if (access.included && access.available) return false
    Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (!access.available) {
            Text(stringResource(R.string.studio_not_set_up), style = MaterialTheme.typography.bodyLarge)
        } else {
            Text(stringResource(R.string.studio_plus), style = MaterialTheme.typography.bodyLarge)
            OutlinedButton(onClick = { openInBrowser(context, "${graph.api.baseUrl}/plans") }) { Text(stringResource(R.string.studio_see_plans)) }
        }
    }
    return true
}

@Composable
private fun SummaryTab(graph: AppGraph, entryId: String, status: AiStatus?, onCharged: () -> Unit, onQuestion: (String) -> Unit) {
    if (PlanNotice("summary", status, graph)) return
    var summary by remember { mutableStateOf<Summary?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    fun load() {
        loading = true
        error = null
        scope.launch {
            try {
                var artifact = graph.api.summary(entryId)
                var wait = 1_500L
                while (artifact.pending) { delay(wait); wait = (wait * 3 / 2).coerceAtMost(15_000); artifact = graph.api.artifact(artifact.id) }
                summary = Summary.of(artifact) ?: throw WallabyException(artifact.error ?: resources.getString(R.string.studio_error_summary))
                onCharged()
            } catch (problem: WallabyException) {
                error = problem.message
            } finally {
                loading = false
            }
        }
    }
    LaunchedEffect(entryId) { load() }
    LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 24.dp).testTag("summary"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Spacer(Modifier.height(8.dp)) }
        val current = summary
        when {
            loading -> item { Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Text("  ${stringResource(R.string.studio_summarizing, featureCost(status, "summary"))}") } }
            error != null -> item { Column { Text(error!!, color = MaterialTheme.colorScheme.error); TextButton(onClick = ::load) { Text(stringResource(R.string.action_try_again)) } } }
            current != null -> {
                item { Text(current.tldr, style = MaterialTheme.typography.bodyLarge) }
                item { Text(stringResource(R.string.studio_key_points), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold) }
                items(current.keyPoints) { point -> Text("• $point", style = MaterialTheme.typography.bodyMedium) }
                if (current.questions.isNotEmpty()) {
                    item { Text(stringResource(R.string.studio_ask_next), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold) }
                    items(current.questions) { question -> AssistChip(onClick = { onQuestion(question) }, label = { Text(question) }) }
                }
            }
        }
        item { Spacer(Modifier.height(24.dp)) }
    }
}

@Composable
private fun featureCost(status: AiStatus?, feature: String): String = when (feature) {
    "summary" -> pluralStringResource(R.plurals.studio_cost_once, StudioCredits.SUMMARY, StudioCredits.SUMMARY)
    "ask", "library_ask" -> pluralStringResource(R.plurals.studio_cost, StudioCredits.ASK, StudioCredits.ASK)
    "audio_overview" -> pluralStringResource(R.plurals.studio_cost, StudioCredits.AUDIO_OVERVIEW, StudioCredits.AUDIO_OVERVIEW)
    else -> ""
}.takeIf { status?.plan != null }.orEmpty()

@Composable
fun AskTab(graph: AppGraph, target: AskTarget, status: AiStatus?, onCitation: (CitedSource) -> Unit, onCharged: () -> Unit = {}) {
    if (PlanNotice(if (target is AskTarget.Library) "library_ask" else "ask", status, graph)) return
    val messages = remember { mutableStateListOf<ThreadMessage>() }
    var threadId by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf("") }
    var streaming by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    LaunchedEffect(target) {
        runCatching { graph.api.thread(target) }.onSuccess { thread -> threadId = thread.threadId; messages.clear(); messages.addAll(thread.messages) }
        pendingQuestion?.let { draft = it; pendingQuestion = null }
    }
    LaunchedEffect(messages.size, streaming) { if (messages.isNotEmpty() || streaming != null) list.animateScrollToItem(messages.size + 1) }
    fun ask() {
        val question = draft.trim()
        if (question.isEmpty() || streaming != null) return
        draft = ""
        error = null
        messages += ThreadMessage(role = "user", content = question)
        streaming = ""
        scope.launch {
            try {
                val (thread, answer) = graph.api.ask(target, question, threadId) { piece -> streaming = (streaming ?: "") + piece }
                threadId = thread.ifBlank { threadId }
                messages += answer
                onCharged()
            } catch (problem: WallabyException) {
                error = problem.message
            } finally {
                streaming = null
            }
        }
    }
    Column {
        LazyColumn(state = list, modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item { Spacer(Modifier.height(8.dp)) }
            if (messages.isEmpty() && streaming == null) item {
                Text(
                    stringResource(if (target is AskTarget.Library) R.string.studio_ask_library_hint else R.string.studio_ask_article_hint),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(8.dp),
                )
            }
            items(messages) { message -> MessageBubble(message, onCitation) }
            streaming?.let { text ->
                item { MessageBubble(ThreadMessage(role = "assistant", content = text.ifEmpty { "…" }), onCitation, live = true) }
            }
            error?.let { item { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(8.dp)) } }
        }
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text(stringResource(R.string.studio_ask_placeholder, featureCost(status, "ask"))) },
                modifier = Modifier.weight(1f).testTag("question"),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { ask() }),
                maxLines = 4,
            )
            IconButton(onClick = ::ask, enabled = draft.isNotBlank() && streaming == null) { Icon(Icons.AutoMirrored.Rounded.Send, stringResource(R.string.studio_tab_ask)) }
        }
    }
}

@Composable
private fun MessageBubble(message: ThreadMessage, onCitation: (CitedSource) -> Unit, live: Boolean = false) {
    val mine = message.role == "user"
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Surface(
            shape = MaterialTheme.shapes.large,
            color = if (mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.semantics { if (live) liveRegion = LiveRegionMode.Polite },
        ) {
            Text(message.content, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(12.dp))
        }
        message.sources.forEach { source ->
            TextButton(onClick = { onCitation(source) }) {
                Text(source.paragraph?.let { stringResource(R.string.studio_source_paragraph, source.n, source.title, it + 1) } ?: stringResource(R.string.studio_source, source.n, source.title), style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}

@Composable
private fun OverviewTab(graph: AppGraph, entryId: String, title: String, status: AiStatus?, onCharged: () -> Unit) {
    if (PlanNotice("audio_overview", status, graph)) return
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    var overviews by remember { mutableStateOf<List<Artifact>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    suspend fun refresh() {
        overviews = runCatching { graph.api.artifacts(entryId = entryId) }.getOrDefault(emptyList()).filter { it.kind == "audio_overview" }
    }
    LaunchedEffect(entryId) {
        refresh()
        // Keep an eye on ones still being written: an overview takes minutes, so less often as it goes.
        var wait = 3_000L
        while (true) {
            delay(wait)
            if (overviews.any { it.pending }) { refresh(); wait = (wait * 3 / 2).coerceAtMost(20_000) } else wait = 3_000L
        }
    }
    LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Spacer(Modifier.height(8.dp)) }
        item {
            Text(stringResource(R.string.studio_overview_intro), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        item {
            Button(onClick = {
                error = null
                scope.launch {
                    runCatching { graph.api.requestArtifact("audio_overview", entryId = entryId) }.onSuccess { refresh(); onCharged() }.onFailure { error = it.message }
                }
            }, enabled = overviews.none { it.pending }) {
                Icon(Icons.Rounded.Podcasts, null)
                Text("  ${stringResource(R.string.studio_make_overview, featureCost(status, "audio_overview"))}")
            }
        }
        error?.let { item { Text(it, color = MaterialTheme.colorScheme.error) } }
        notice?.let { item { Text(it, color = MaterialTheme.colorScheme.primary) } }
        items(overviews, key = { it.id }) { overview ->
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(overview.title ?: stringResource(R.string.studio_tab_overview), style = MaterialTheme.typography.titleSmall)
                        Text(
                            when { overview.ready -> overview.createdAt.take(10); overview.pending -> stringResource(R.string.studio_writing_script); else -> overview.error ?: stringResource(R.string.studio_failed) },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (overview.pending) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    if (overview.ready) {
                        IconButton(onClick = {
                            PlaybackConnection.ensure(context)
                            graph.listen.play(Track.Overview(overview.id, overview.title ?: resources.getString(R.string.studio_overview_of, title)))
                        }) { Icon(Icons.Rounded.PlayArrow, stringResource(R.string.listen_play)) }
                        IconButton(onClick = {
                            scope.launch {
                                runCatching { graph.library.enqueueOverview(overview.id) }
                                    .onSuccess { graph.listen.setQueue(it); notice = resources.getString(R.string.reader_added_to_queue) }
                                    .onFailure { error = it.message }
                            }
                        }) { Icon(Icons.Rounded.PlaylistAdd, stringResource(R.string.studio_add_to_queue)) }
                    }
                }
            }
        }
        item { Spacer(Modifier.height(24.dp)) }
    }
}
