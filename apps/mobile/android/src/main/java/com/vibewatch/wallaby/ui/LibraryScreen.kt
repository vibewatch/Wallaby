package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.content.ClipboardManager
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.automirrored.rounded.PlaylistAdd
import androidx.compose.material.icons.automirrored.rounded.PlaylistPlay
import androidx.compose.material.icons.rounded.Headphones
import androidx.compose.material.icons.rounded.PlayCircle
import androidx.compose.material.icons.rounded.Podcasts
import androidx.compose.material.icons.rounded.QueuePlayNext
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.InputChip
import androidx.compose.material3.LocalContentColor
import androidx.compose.material.icons.rounded.Sell
import androidx.compose.material.icons.rounded.SyncProblem
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.material.icons.rounded.ErrorOutline
import com.vibewatch.wallaby.core.api.ReadingLength
import com.vibewatch.wallaby.core.api.LibraryOrder
import androidx.compose.material3.FilterChip
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Timer
import androidx.compose.material.icons.automirrored.rounded.Sort
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.ui.unit.Dp
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.R
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.material3.Surface
import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.ReviewItem
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.playback.PlaybackConnection
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.AutoStories
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Inbox
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.LocalOffer
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.StarBorder
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.SelectAll
import androidx.compose.material3.BottomAppBar
import androidx.compose.foundation.layout.RowScope
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.offline.RefusedLink
import com.vibewatch.wallaby.core.offline.StuckChange
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.vibewatch.wallaby.core.library.LibraryModel
import com.vibewatch.wallaby.core.library.LibraryState
import com.vibewatch.wallaby.core.api.readingTimeLabel
import com.vibewatch.wallaby.core.api.sharedLink
import com.vibewatch.wallaby.work.SyncWork
import kotlinx.coroutines.launch
import java.net.URI

private val LibraryView.icon: ImageVector
    get() = when (this) {
        LibraryView.Unread -> Icons.Rounded.Inbox
        LibraryView.Starred -> Icons.Rounded.Star
        LibraryView.Archive -> Icons.Rounded.Archive
        LibraryView.All -> Icons.Rounded.AutoStories
    }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryScreen(
    model: LibraryModel,
    graph: AppGraph,
    onOpen: (Entry) -> Unit,
    onOpenEntry: (String, Int?) -> Unit,
    onQueue: () -> Unit,
    onSettings: () -> Unit,
    onPassage: () -> Unit,
    onDisconnect: () -> Unit,
    bottomInset: Dp = 0.dp,
) {
    val api = graph.api
    val library = graph.library
    var menuFor by remember { mutableStateOf<Entry?>(null) }
    var tagging by remember { mutableStateOf<Entry?>(null) }
    var filtering by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    var briefing by remember { mutableStateOf<Briefing?>(null) }
    LaunchedEffect(graph) {
        val latest = runCatching { library.latestBriefing() }.getOrNull()
        graph.widgetFeed.refresh()
        briefing = latest?.takeIf { it.status == "ready" && it.artifactId != null }
    }
    val state by model.state.collectAsStateWithLifecycle()
    // Back from another app (a link shared from the browser, articles archived on the web): the
    // list and the articles kept offline catch up.
    val resumeScope = rememberCoroutineScope()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        model.resumed()
        resumeScope.launch { runCatching { library.refreshKept() } }
    }
    var review by remember { mutableStateOf<List<ReviewItem>>(emptyList()) }
    LaunchedEffect(graph, state.offline) { review = runCatching { library.review() }.getOrNull()?.items.orEmpty() }
    val context = LocalContext.current
    val resources = LocalResources.current
    var searching by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var adding by remember { mutableStateOf(false) }
    var confirmDisconnect by remember { mutableStateOf(false) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val list = rememberLazyListState()
    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    // The bar collapses a little with every scrolled frame; the title only changes where it crosses half.
    val headerShown by remember { derivedStateOf { scrollBehavior.state.collapsedFraction < 0.5f } }

    // Load the next page as the reader nears the end of the list.
    val nearEnd by remember { derivedStateOf { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= list.layoutInfo.totalItemsCount - 5 } ?: false } }
    LaunchedEffect(nearEnd, state.items.size) { if (nearEnd) model.loadMore() }
    val atTop by remember { derivedStateOf { list.firstVisibleItemIndex == 0 } }

    fun closeSearch() { searching = false; query = ""; if (state.query.isNotEmpty()) model.search("") }
    BackHandler(enabled = searching) { closeSearch() }

    // Selecting several articles at once: null when not selecting.
    var selection by remember { mutableStateOf<Set<String>?>(null) }
    var taggingMany by remember { mutableStateOf<List<Entry>?>(null) }
    var deletingMany by remember { mutableStateOf<List<Entry>?>(null) }
    BackHandler(enabled = selection != null) { selection = null }
    LaunchedEffect(state.view, state.query, state.tag, state.site) { selection = null }
    fun pick(entry: Entry) {
        val now = selection.orEmpty().let { if (entry.id in it) it - entry.id else it + entry.id }
        selection = now.takeIf { it.isNotEmpty() }
    }
    fun picked(): List<Entry> = state.items.filter { it.id in selection.orEmpty() }.also { selection = null }

    /** Archives (or stars) the selected articles together, with one undo for all of them. */
    fun changeSelected(archive: Boolean) {
        val entries = picked()
        val on = if (archive) state.view != LibraryView.Archive else !entries.all { it.starred }
        val changing = entries.filter { (if (archive) it.archived else it.starred) != on }
        if (changing.isEmpty()) return
        scope.launch {
            val updated = runCatching {
                if (archive) library.updateAll(changing, archived = on) else library.updateAll(changing, starred = on)
            }.getOrElse { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_changes_not_saved)); return@launch }
            updated.forEach(model::replace)
            val plural = when {
                archive && on -> R.plurals.library_archived_many
                archive -> R.plurals.library_marked_unread_many
                on -> R.plurals.library_starred_many
                else -> R.plurals.library_unstarred_many
            }
            val message = resources.getQuantityString(plural, updated.size, updated.size)
            if (snackbar.showSnackbar(message, actionLabel = resources.getString(R.string.action_undo), duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed) {
                runCatching { if (archive) library.updateAll(updated, archived = !on) else library.updateAll(updated, starred = !on) }
                    .onSuccess { it.forEach(model::replace); model.refresh() }
                    .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_changes_not_undone)) }
            }
        }
    }

    fun queueSelected() {
        val entries = picked()
        scope.launch {
            runCatching { library.enqueueAll(entries) }
                .onSuccess { graph.listen.setQueue(it); snackbar.showSnackbar(resources.getQuantityString(R.plurals.library_queued_many, entries.size, entries.size)) }
                .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_queue_not_changed)) }
        }
    }

    /** Stars or archives from the list, with an undo for archiving since the card leaves the view. */
    fun toggle(entry: Entry, archive: Boolean) {
        scope.launch {
            val result = runCatching {
                if (archive) library.update(entry, archived = !entry.archived) else library.update(entry, starred = !entry.starred)
            }
            val updated = result.getOrElse { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_change_not_saved)); return@launch }
            model.replace(updated)
            if (!archive) return@launch
            val outcome = snackbar.showSnackbar(
                if (updated.archived) resources.getString(R.string.library_archived_one, entry.title.take(40)) else resources.getString(R.string.library_marked_unread),
                actionLabel = resources.getString(R.string.action_undo),
                duration = SnackbarDuration.Short,
            )
            if (outcome == SnackbarResult.ActionPerformed) {
                runCatching { library.update(updated, archived = entry.archived) }.onSuccess { model.replace(it); model.refresh() }
            }
        }
    }

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            val selected = selection
            AnimatedContent(if (selected != null) 2 else if (searching) 1 else 0, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "top bar") { bar ->
                if (bar == 2) {
                    TopAppBar(
                        title = { (selection?.size ?: 0).let { Text(pluralStringResource(R.plurals.library_selected, it, it)) } },
                        navigationIcon = { IconButton(onClick = { selection = null }) { Icon(Icons.Rounded.Close, stringResource(R.string.library_stop_selecting)) } },
                        actions = {
                            IconButton(onClick = { selection = state.items.map { it.id }.toSet() }) { Icon(Icons.Rounded.SelectAll, pluralStringResource(R.plurals.library_select_all, state.items.size, state.items.size)) }
                        },
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
                    )
                } else if (bar == 1) {
                    SearchBar(query, onQuery = { query = it }, onSearch = { model.search(query) }, onClose = ::closeSearch)
                } else {
                    LargeTopAppBar(
                        title = {
                            Column {
                                Text(state.view.label, style = MaterialTheme.typography.headlineMedium)
                                if (headerShown) {
                                    Text(
                                        headerLine(state),
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        },
                        navigationIcon = { Box(Modifier.padding(start = 12.dp, end = 4.dp)) { BrandMark(32.dp) } },
                        actions = {
                            IconButton(onClick = { asking = true }) { Icon(Icons.Rounded.AutoAwesome, stringResource(R.string.library_ask)) }
                            IconButton(onClick = { searching = true }) { Icon(Icons.Rounded.Search, stringResource(R.string.library_search)) }
                            IconButton(onClick = { filtering = true }) {
                                Icon(Icons.Rounded.Sell, if (state.tag == null) stringResource(R.string.library_filter_by_tag) else stringResource(R.string.library_filtered_by_tag, state.tag!!.label), tint = if (state.tag == null) LocalContentColor.current else MaterialTheme.colorScheme.primary)
                            }
                            IconButton(onClick = onQueue) { Icon(Icons.AutoMirrored.Rounded.PlaylistPlay, stringResource(R.string.library_listen_queue)) }
                            OverflowMenu(
                                host = runCatching { URI(api.baseUrl).host }.getOrNull().orEmpty(),
                                onOpenWeb = { openInBrowser(context, "${api.baseUrl}/entries") },
                                onSettings = onSettings,
                                onPassage = onPassage,
                                onDisconnect = { confirmDisconnect = true },
                            )
                        },
                        colors = TopAppBarDefaults.topAppBarColors(
                            containerColor = MaterialTheme.colorScheme.background,
                            scrolledContainerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                        scrollBehavior = scrollBehavior,
                    )
                }
            }
        },
        bottomBar = {
            if (selection != null) {
                BottomAppBar(modifier = Modifier.padding(bottom = bottomInset), containerColor = MaterialTheme.colorScheme.surfaceContainer) {
                    val inArchive = state.view == LibraryView.Archive
                    val allStarred = state.items.filter { it.id in selection.orEmpty() }.all { it.starred }
                    SelectionAction(if (inArchive) Icons.Rounded.Unarchive else Icons.Rounded.Archive, stringResource(if (inArchive) R.string.action_mark_unread else R.string.action_archive), "select-archive") { changeSelected(archive = true) }
                    SelectionAction(if (allStarred) Icons.Rounded.StarBorder else Icons.Rounded.Star, stringResource(if (allStarred) R.string.action_remove_star else R.string.action_star), "select-star") { changeSelected(archive = false) }
                    SelectionAction(Icons.Rounded.Sell, stringResource(R.string.library_tag), "select-tag") { taggingMany = picked() }
                    SelectionAction(Icons.AutoMirrored.Rounded.PlaylistAdd, stringResource(R.string.library_queue), "select-queue") { queueSelected() }
                    SelectionAction(Icons.Rounded.Delete, stringResource(R.string.action_delete), "select-delete") { deletingMany = picked() }
                }
            } else if (state.query.isEmpty()) {
                NavigationBar(modifier = Modifier.padding(bottom = bottomInset), containerColor = MaterialTheme.colorScheme.surfaceContainer) {
                    LibraryView.entries.forEach { view ->
                        NavigationBarItem(
                            selected = state.view == view,
                            onClick = { model.select(view); scope.launch { list.scrollToItem(0) } },
                            icon = { Icon(view.icon, contentDescription = null) },
                            label = { Text(view.label) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                selectedTextColor = MaterialTheme.colorScheme.primary,
                                indicatorColor = MaterialTheme.colorScheme.primaryContainer,
                            ),
                        )
                    }
                }
            }
        },
        floatingActionButton = {
            if (!searching && selection == null) {
                ExtendedFloatingActionButton(
                    onClick = { adding = true },
                    expanded = atTop,
                    icon = { Icon(Icons.Rounded.Add, null) },
                    text = { Text(stringResource(R.string.library_save_link)) },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        // Continue reading appears above the list once loaded, where the list's kept position would leave
        // it just out of sight: bring it into view if the reader is at the top.
        val firstContinued = state.reading.firstOrNull()?.id
        LaunchedEffect(firstContinued) {
            if (firstContinued != null && list.firstVisibleItemIndex <= 2) list.animateScrollToItem(0)
        }
        PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = model::refresh, modifier = Modifier.padding(padding).fillMaxSize()) {
            when {
                state.items.isEmpty() && state.loading -> Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    repeat(4) { SkeletonCard() }
                }
                state.items.isEmpty() && state.error != null -> EmptyState(Icons.Rounded.CloudOff, stringResource(R.string.library_error_title), state.error!!, stringResource(R.string.action_try_again), model::refresh)
                state.items.isEmpty() && state.query.isNotEmpty() -> EmptyState(Icons.Rounded.SearchOff, stringResource(R.string.library_nothing_found), stringResource(R.string.library_nothing_found_body, state.query))
                state.items.isEmpty() && !state.hasMore && state.site != null -> EmptyState(Icons.Rounded.Language, stringResource(R.string.library_nothing_from_site, state.site!!), stringResource(R.string.library_nothing_from_site_body), stringResource(R.string.library_show_every_site), { model.filterSite(null) })
                state.items.isEmpty() && !state.hasMore && state.length != null -> EmptyState(Icons.Rounded.Timer, stringResource(R.string.library_nothing_of_length, state.length!!.label.lowercase()), stringResource(R.string.library_nothing_of_length_body), stringResource(R.string.library_show_every_length), { model.filterLength(null) })
                state.items.isEmpty() && !state.hasMore && state.tag != null -> EmptyState(Icons.Rounded.Sell, stringResource(R.string.library_nothing_tagged, state.tag!!.label), stringResource(R.string.library_nothing_tagged_body), stringResource(R.string.library_show_all_articles), { model.filter(null) })
                state.items.isEmpty() && !state.hasMore -> EmptyView(state.view) { adding = true }
                else -> LazyColumn(
                    state = list,
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxSize().testTag("entries"),
                ) {
                    if (state.offline) {
                        item(key = "offline") { OfflineBanner() }
                    }
                    if (state.waiting.isNotEmpty()) {
                        item(key = "waiting") { WaitingLinks(state.waiting) }
                    }
                    state.stuck?.let { stuck ->
                        item(key = "stuck") { StuckChangeCard(stuck, onRetry = model::refresh, onDrop = model::discardStuck) }
                    }
                    if (state.refused.isNotEmpty()) {
                        item(key = "refused") { RefusedLinks(state.refused, onDismiss = model::dismissRefused) }
                    }
                    if (state.reading.isNotEmpty()) {
                        item(key = "continue") { ContinueReading(state.reading, onOpen) }
                    }
                    state.site?.let { site ->
                        item(key = "site") {
                            InputChip(
                                selected = true,
                                onClick = { model.filterSite(null) },
                                label = { Text(site) },
                                leadingIcon = { Icon(Icons.Rounded.Language, null, Modifier.size(InputChipDefaults.IconSize)) },
                                trailingIcon = { Icon(Icons.Rounded.Close, stringResource(R.string.library_show_every_site), Modifier.size(InputChipDefaults.IconSize)) },
                            )
                        }
                    }
                    if (state.query.isEmpty()) {
                        item(key = "refine") { Refine(state.order, state.length, model::order, model::filterLength) }
                    }
                    state.tag?.let { tag ->
                        item(key = "tag") {
                            InputChip(
                                selected = true,
                                onClick = { model.filter(null) },
                                label = { Text("#${tag.label}") },
                                leadingIcon = { Icon(Icons.Rounded.Sell, null, Modifier.size(InputChipDefaults.IconSize)) },
                                trailingIcon = { Icon(Icons.Rounded.Close, stringResource(R.string.library_show_all_articles), Modifier.size(InputChipDefaults.IconSize)) },
                            )
                        }
                    }
                    val today = briefing
                    if (today != null && state.view == LibraryView.Unread && state.query.isEmpty()) {
                        item(key = "briefing") {
                            BriefingCard(today, onPlay = {
                                PlaybackConnection.ensure(context)
                                graph.listen.play(Track.Overview(today.artifactId!!, resources.getString(R.string.library_todays_briefing)))
                            })
                        }
                    }
                    if (review.isNotEmpty() && state.view == LibraryView.Unread && state.query.isEmpty() && state.tag == null && state.site == null) {
                        item(key = "review") {
                            ReviewCard(
                                review,
                                onOpen = { onOpenEntry(it.entry.id, it.paragraph) },
                                onAnswer = { item, result ->
                                    review = review - item
                                    scope.launch {
                                        try {
                                            library.answerReview(item, result)
                                        } catch (error: Exception) {
                                            review = listOf(item) + review
                                            snackbar.showSnackbar(error.message ?: resources.getString(R.string.library_answer_not_saved))
                                        }
                                    }
                                },
                            )
                        }
                    }
                    if (state.query.isNotEmpty()) {
                        item(key = "results") {
                            Text(
                                pluralStringResource(R.plurals.library_results_for, state.total, state.total, state.query),
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(vertical = 4.dp),
                            )
                        }
                    }
                    val picking = selection
                    if (picking != null) items(state.items, key = { it.id }, contentType = { "entry" }) { entry ->
                        ArticleCard(entry, api.baseUrl, onClick = { pick(entry) }, offline = library.isOffline(entry.id), onLongClick = { pick(entry) }, selected = entry.id in picking, modifier = Modifier.animateItem())
                    } else items(state.items, key = { it.id }, contentType = { "entry" }) { entry ->
                        SwipeableCard(entry, onStar = { toggle(entry, archive = false) }, onArchive = { toggle(entry, archive = true) }, modifier = Modifier.animateItem()) {
                            ArticleCard(entry, api.baseUrl, onClick = { onOpen(entry) }, offline = library.isOffline(entry.id), onLongClick = { menuFor = entry })
                        }
                    }
                    if (state.loading) item(key = "more") {
                        Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp) }
                    }
                }
            }
        }
    }

    menuFor?.let { entry ->
        EntryActionsSheet(
            entry,
            onDismiss = { menuFor = null },
            onQueue = { next ->
                menuFor = null
                scope.launch {
                    val result = runCatching { library.enqueue(entry, next) }
                    result.onSuccess { queue ->
                        graph.listen.setQueue(queue)
                        val outcome = snackbar.showSnackbar(resources.getString(if (next) R.string.library_plays_next else R.string.library_added_to_queue), actionLabel = resources.getString(R.string.action_undo), duration = SnackbarDuration.Short)
                        if (outcome == SnackbarResult.ActionPerformed) queue.firstOrNull { it.entry?.id == entry.id }?.let { item -> graph.listen.setQueue(library.dequeue(item)) }
                    }.onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_queue_not_changed)) }
                }
            },
            onListen = {
                menuFor = null
                PlaybackConnection.ensure(context)
                graph.listen.play(Track.Article(entry.id, entry.displayTitle, entry.domain, entry.previewImage, entry.listenParagraph))
            },
            onStar = { menuFor = null; toggle(entry, archive = false) },
            onArchive = { menuFor = null; toggle(entry, archive = true) },
            onTags = { menuFor = null; tagging = entry },
            onSite = { menuFor = null; model.filterSite(entry.domain); scope.launch { list.scrollToItem(0) } },
            onSelect = { menuFor = null; selection = setOf(entry.id) },
        )
    }

    taggingMany?.let { entries ->
        TagEditorSheet(pluralStringResource(R.plurals.articles_count, entries.size, entries.size).replaceFirstChar { it.uppercase() }, emptyList(), library, onDismiss = { taggingMany = null }) { tags ->
            taggingMany = null
            if (tags.isEmpty()) return@TagEditorSheet
            scope.launch {
                runCatching { library.tagAll(entries, tags) }
                    .onSuccess { it.forEach(model::replace); snackbar.showSnackbar(resources.getQuantityString(R.plurals.library_tagged_many, it.size, it.size, tags.joinToString(" ") { tag -> "#$tag" })) }
                    .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_tags_not_saved)) }
            }
        }
    }

    deletingMany?.let { entries ->
        AlertDialog(
            onDismissRequest = { deletingMany = null },
            icon = { Icon(Icons.Rounded.Delete, null) },
            title = { Text(pluralStringResource(R.plurals.library_delete_many_title, entries.size, entries.size)) },
            text = { Text(stringResource(R.string.library_delete_many_body)) },
            confirmButton = {
                TextButton(onClick = {
                    deletingMany = null
                    scope.launch {
                        runCatching { library.deleteAll(entries.map { it.id }) }
                            .onSuccess { entries.forEach { model.remove(it.id) }; snackbar.showSnackbar(resources.getQuantityString(R.plurals.library_deleted_many, entries.size, entries.size)) }
                            .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_not_deleted)) }
                    }
                }) { Text(stringResource(R.string.action_delete), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deletingMany = null }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }

    tagging?.let { entry ->
        TagEditorSheet(entry.displayTitle, entry.tags, library, onDismiss = { tagging = null }) { tags ->
            tagging = null
            scope.launch {
                runCatching { library.setTags(entry, tags) }
                    .onSuccess { model.replace(it); snackbar.showSnackbar(if (it.tags.isEmpty()) resources.getString(R.string.library_tags_removed) else resources.getString(R.string.library_tagged, it.tags.joinToString(" ") { tag -> "#$tag" })) }
                    .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.library_tags_not_saved)) }
            }
        }
    }

    if (asking) {
        LibraryAskSheet(graph, state.tag?.label, state.offline, onDismiss = { asking = false }) { source ->
            asking = false
            onOpenEntry(source.entryId, source.paragraph)
        }
    }

    if (filtering) {
        TagFilterSheet(state.tag, library, onDismiss = { filtering = false }) { tag ->
            filtering = false
            model.filter(tag)
            scope.launch { list.scrollToItem(0) }
        }
    }

    if (adding) {
        SaveLinkSheet(onDismiss = { adding = false }) { link, tags ->
            adding = false
            scope.launch {
                val message = try {
                    val result = graph.library.save(link, tags)
                    model.refresh()
                    when {
                        result == null -> { SyncWork.whenOnline(context); resources.getString(R.string.library_saved_on_phone) }
                        result.created -> resources.getString(R.string.library_saved, result.entry.title.take(48))
                        else -> resources.getString(R.string.library_already_saved)
                    }
                } catch (error: Exception) {
                    error.message ?: resources.getString(R.string.library_link_not_saved)
                }
                snackbar.showSnackbar(message)
            }
        }
    }

    if (confirmDisconnect) {
        AlertDialog(
            onDismissRequest = { confirmDisconnect = false },
            icon = { Icon(Icons.AutoMirrored.Rounded.Logout, null) },
            title = { Text(stringResource(R.string.library_disconnect_title)) },
            text = {
                val unsent = remember { library.unsentChanges() }
                Text(
                    (if (unsent > 0) pluralStringResource(R.plurals.library_disconnect_unsent, unsent, unsent) + " " else "") +
                        stringResource(R.string.library_disconnect_body),
                )
            },
            confirmButton = { TextButton(onClick = { confirmDisconnect = false; onDisconnect() }) { Text(stringResource(R.string.library_disconnect), color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { confirmDisconnect = false }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

@Composable
private fun headerLine(state: LibraryState): String = when {
    state.loading && state.items.isEmpty() -> stringResource(R.string.library_gathering)
    state.total == 0 -> stringResource(R.string.library_nothing_here_yet)
    else -> {
        val count = pluralStringResource(R.plurals.articles_count, state.total, state.total)
        state.items.sumOf { it.readingTime }.takeIf { it > 0 && !state.hasMore }
            ?.let { stringResource(R.string.library_of_reading, count, readingTimeLabel(it)!!.removeSuffix(" read")) } ?: count
    }
}

@Composable
private fun EmptyView(view: LibraryView, onAdd: () -> Unit) = when (view) {
    LibraryView.Unread -> EmptyState(Icons.Rounded.Inbox, stringResource(R.string.library_empty_unread), stringResource(R.string.library_empty_unread_body), stringResource(R.string.library_save_link), onAdd)
    LibraryView.Starred -> EmptyState(Icons.Rounded.StarBorder, stringResource(R.string.library_empty_starred), stringResource(R.string.library_empty_starred_body))
    LibraryView.Archive -> EmptyState(Icons.Rounded.Archive, stringResource(R.string.library_empty_archive), stringResource(R.string.library_empty_archive_body))
    LibraryView.All -> EmptyState(Icons.Rounded.AutoStories, stringResource(R.string.library_empty_all), stringResource(R.string.library_empty_all_body), stringResource(R.string.library_save_link), onAdd)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SearchBar(query: String, onQuery: (String) -> Unit, onSearch: () -> Unit, onClose: () -> Unit) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    TopAppBar(
        title = {
            TextField(
                value = query,
                onValueChange = onQuery,
                placeholder = { Text(stringResource(R.string.library_search_placeholder)) },
                textStyle = MaterialTheme.typography.bodyLarge,
                singleLine = true,
                leadingIcon = { Icon(Icons.Rounded.Search, null) },
                trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { onQuery("") }) { Icon(Icons.Rounded.Close, stringResource(R.string.library_clear)) } },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { onSearch() }),
                shape = CircleShape,
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                ),
                modifier = Modifier.fillMaxWidth().padding(end = 12.dp).focusRequester(focus).testTag("search"),
            )
        },
        navigationIcon = { IconButton(onClick = onClose) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, stringResource(R.string.library_close_search)) } },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
    )
}

@Composable
private fun OverflowMenu(host: String, onOpenWeb: () -> Unit, onSettings: () -> Unit, onPassage: () -> Unit, onDisconnect: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Rounded.MoreVert, stringResource(R.string.action_more)) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            Text(
                stringResource(R.string.library_connected_to, host),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
            DropdownMenuItem(text = { Text(stringResource(R.string.library_add_passage)) }, leadingIcon = { Icon(Icons.Rounded.PhotoCamera, null) }, onClick = { open = false; onPassage() })
            DropdownMenuItem(text = { Text(stringResource(R.string.library_settings)) }, leadingIcon = { Icon(Icons.Rounded.Settings, null) }, onClick = { open = false; onSettings() })
            DropdownMenuItem(text = { Text(stringResource(R.string.library_open_web)) }, leadingIcon = { Icon(Icons.Rounded.OpenInBrowser, null) }, onClick = { open = false; onOpenWeb() })
            DropdownMenuItem(text = { Text(stringResource(R.string.library_disconnect)) }, leadingIcon = { Icon(Icons.AutoMirrored.Rounded.Logout, null) }, onClick = { open = false; onDisconnect() })
        }
    }
}

/** Swipe right to star, left to archive; the card springs back once the change is sent. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeableCard(entry: Entry, onStar: () -> Unit, onArchive: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val swipe = rememberSwipeToDismissBoxState()
    val scope = rememberCoroutineScope()
    SwipeToDismissBox(
        state = swipe,
        modifier = modifier,
        onDismiss = { direction ->
            if (direction == SwipeToDismissBoxValue.StartToEnd) onStar() else if (direction == SwipeToDismissBoxValue.EndToStart) onArchive()
            scope.launch { swipe.reset() }
        },
        backgroundContent = {
            val toStar = swipe.dismissDirection == SwipeToDismissBoxValue.StartToEnd
            val (color, icon, label) = if (toStar) {
                Triple(MaterialTheme.colorScheme.tertiaryContainer, if (entry.starred) Icons.Rounded.StarBorder else Icons.Rounded.Star, stringResource(if (entry.starred) R.string.action_remove_star else R.string.action_star))
            } else {
                Triple(MaterialTheme.colorScheme.secondaryContainer, if (entry.archived) Icons.Rounded.Unarchive else Icons.Rounded.Archive, stringResource(if (entry.archived) R.string.action_mark_unread else R.string.action_archive))
            }
            Row(
                Modifier.fillMaxSize().clip(MaterialTheme.shapes.large).background(color).padding(horizontal = 24.dp),
                horizontalArrangement = if (toStar) Arrangement.Start else Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(icon, null)
                Spacer(Modifier.width(8.dp))
                Text(label, fontWeight = FontWeight.SemiBold)
            }
        },
    ) { content() }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SaveLinkSheet(onDismiss: () -> Unit, onSave: (String, List<String>) -> Unit) {
    val context = LocalContext.current
    var text by remember { mutableStateOf("") }
    var tags by remember { mutableStateOf("") }
    val link = sharedLink(text)
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun save() { link?.let { onSave(it, tags.split(",").map(String::trim).filter(String::isNotEmpty).distinct()) } }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 24.dp).navigationBarsPadding().imePadding(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(stringResource(R.string.library_save_link), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.library_save_link_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                label = { Text(stringResource(R.string.library_article_address)) },
                placeholder = { Text("https://…") },
                leadingIcon = { Icon(Icons.Rounded.Link, null) },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("link"),
            )
            AssistChip(
                onClick = { clipboardText(context)?.let { text = it } },
                label = { Text(stringResource(R.string.library_paste)) },
                leadingIcon = { Icon(Icons.Rounded.ContentPaste, null, Modifier.size(AssistChipDefaults.IconSize)) },
            )
            OutlinedTextField(
                value = tags,
                onValueChange = { tags = it },
                label = { Text(stringResource(R.string.library_tags_optional)) },
                placeholder = { Text(stringResource(R.string.library_tags_placeholder)) },
                leadingIcon = { Icon(Icons.Rounded.LocalOffer, null) },
                singleLine = true,
                shape = MaterialTheme.shapes.medium,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { save() }),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(4.dp))
            Button(onClick = ::save, enabled = link != null, modifier = Modifier.fillMaxWidth().height(52.dp), shape = MaterialTheme.shapes.medium) {
                Icon(Icons.Rounded.Add, null)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.library_save_to_library))
            }
        }
    }
}

private fun clipboardText(context: Context): String? {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return null
    val clip = clipboard.primaryClip ?: return null
    if (clip.itemCount == 0) return null
    return clip.getItemAt(0).coerceToText(context)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
}

/** The list's order, and reading-time chips: something short for five minutes, or a long read. */
@Composable
private fun Refine(order: LibraryOrder, length: ReadingLength?, onOrder: (LibraryOrder) -> Unit, onLength: (ReadingLength?) -> Unit) {
    var ordering by remember { mutableStateOf(false) }
    val orderDescription = stringResource(R.string.library_order, order.label)
    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().testTag("refine")) {
        item {
            Box {
                AssistChip(
                    onClick = { ordering = true },
                    label = { Text(order.label) },
                    leadingIcon = { Icon(Icons.AutoMirrored.Rounded.Sort, null, Modifier.size(AssistChipDefaults.IconSize)) },
                    modifier = Modifier.semantics { contentDescription = orderDescription },
                )
                DropdownMenu(expanded = ordering, onDismissRequest = { ordering = false }) {
                    LibraryOrder.entries.forEach { choice ->
                        DropdownMenuItem(
                            text = { Text(choice.label) },
                            trailingIcon = { if (choice == order) Icon(Icons.Rounded.Check, null) },
                            onClick = { ordering = false; onOrder(choice) },
                        )
                    }
                }
            }
        }
        items(ReadingLength.entries) { choice ->
            FilterChip(selected = length == choice, onClick = { onLength(if (length == choice) null else choice) }, label = { Text(choice.label) })
        }
    }
}

/** Articles started and not finished, on any device: one tap goes back to where they were left. */
@Composable
private fun ContinueReading(entries: List<Entry>, onOpen: (Entry) -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("continue-reading"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.library_continue_reading), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(entries, key = { it.id }) { entry ->
                val percent = (entry.readingProgress * 100).toInt()
                val description = pluralStringResource(R.plurals.library_continue_entry, percent, entry.displayTitle, percent)
                Surface(
                    onClick = { onOpen(entry) },
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.surfaceContainerHigh,
                    modifier = Modifier.width(220.dp).semantics { contentDescription = description },
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(entry.displayTitle, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.heightIn(min = 40.dp))
                        entry.domain?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
                        LinearProgressIndicator(progress = { entry.readingProgress.toFloat() }, modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        }
    }
}

@Composable
private fun WaitingLinks(links: List<String>) {
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().testTag("waiting-links")) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Icon(Icons.Rounded.CloudUpload, null)
                Text(
                    pluralStringResource(R.plurals.library_waiting_links, links.size, links.size),
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            links.take(3).forEach { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            if (links.size > 3) Text(pluralStringResource(R.plurals.library_and_more, links.size - 3, links.size - 3), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun RefusedLinks(links: List<RefusedLink>, onDismiss: () -> Unit) {
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth().testTag("refused-links")) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Icon(Icons.Rounded.ErrorOutline, null)
                Text(
                    pluralStringResource(R.plurals.library_refused_links, links.size, links.size),
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_dismiss)) }
            }
            links.forEach { link ->
                Text(link.url, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(link.reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onErrorContainer)
            }
        }
    }
}

@Composable
private fun StuckChangeCard(stuck: StuckChange, onRetry: () -> Unit, onDrop: () -> Unit) {
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.errorContainer, modifier = Modifier.fillMaxWidth().testTag("stuck-change")) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Icon(Icons.Rounded.SyncProblem, null)
                Text(stringResource(R.string.library_stuck_title), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f).semantics { heading() })
            }
            Text(
                stringResource(R.string.library_stuck_body, stuck.kind, stuck.reason.trimEnd('.')),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onErrorContainer,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onRetry) { Text(stringResource(R.string.action_try_again)) }
                TextButton(onClick = onDrop) { Text(stringResource(R.string.library_stuck_drop)) }
            }
        }
    }
}

@Composable
private fun OfflineBanner() {
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(Icons.Rounded.CloudOff, null)
            Text(stringResource(R.string.library_offline), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** Today's personal briefing, an audio overview of recent saves made each morning. */
@Composable
private fun BriefingCard(briefing: Briefing, onPlay: () -> Unit) {
    Surface(onClick = onPlay, shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.primaryContainer, modifier = Modifier.fillMaxWidth().testTag("briefing")) {
        Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Icon(Icons.Rounded.Podcasts, null, Modifier.size(32.dp))
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.library_todays_briefing), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                val about = briefing.entries.take(3).joinToString(" · ") { it.title }.ifBlank { stringResource(R.string.library_recent_saves) }
                val minutes = briefing.minutes.takeIf { it > 0 }?.let { stringResource(R.string.library_minutes, it) }
                Text(listOfNotNull(minutes, about).joinToString(" · "), style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.Rounded.PlayCircle, stringResource(R.string.library_play_briefing), Modifier.size(40.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun EntryActionsSheet(entry: Entry, onDismiss: () -> Unit, onQueue: (next: Boolean) -> Unit, onListen: () -> Unit, onStar: () -> Unit, onArchive: () -> Unit, onTags: () -> Unit, onSite: () -> Unit, onSelect: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(bottom = 24.dp).navigationBarsPadding()) {
            Text(entry.displayTitle, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            SheetAction(Icons.Rounded.Headphones, stringResource(R.string.library_listen_now), onListen)
            SheetAction(Icons.AutoMirrored.Rounded.PlaylistAdd, stringResource(R.string.library_add_to_queue)) { onQueue(false) }
            SheetAction(Icons.Rounded.QueuePlayNext, stringResource(R.string.library_play_next)) { onQueue(true) }
            SheetAction(if (entry.starred) Icons.Rounded.StarBorder else Icons.Rounded.Star, stringResource(if (entry.starred) R.string.action_remove_star else R.string.action_star), onStar)
            SheetAction(if (entry.archived) Icons.Rounded.Unarchive else Icons.Rounded.Archive, stringResource(if (entry.archived) R.string.action_mark_unread else R.string.action_archive), onArchive)
            SheetAction(Icons.Rounded.Sell, stringResource(if (entry.tags.isEmpty()) R.string.library_add_tags else R.string.library_tags), onTags)
            entry.domain?.let { domain -> SheetAction(Icons.Rounded.Language, stringResource(R.string.library_more_from, domain.removePrefix("www.")), onSite) }
            SheetAction(Icons.Rounded.CheckCircle, stringResource(R.string.library_select_several), onSelect)
        }
    }
}

@Composable
fun SheetAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(onClick = onClick).padding(horizontal = 24.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Icon(icon, null)
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
private fun RowScope.SelectionAction(icon: ImageVector, label: String, tag: String, onClick: () -> Unit) {
    Column(
        Modifier.weight(1f).clip(MaterialTheme.shapes.medium).clickable(onClick = onClick).padding(vertical = 6.dp).testTag(tag),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(icon, null)
        Text(label, style = MaterialTheme.typography.labelMedium)
    }
}
