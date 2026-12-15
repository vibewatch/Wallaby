package com.vibewatch.wallaby.ui

import com.vibewatch.wallaby.app.AppLocks
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.core.security.AppLock
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.compose.foundation.clickable
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.BriefingSettings
import com.vibewatch.wallaby.core.api.BriefingSource
import com.vibewatch.wallaby.core.api.PreferenceChanges
import com.vibewatch.wallaby.core.api.ReviewSettings
import com.vibewatch.wallaby.data.OfflineSettings
import com.vibewatch.wallaby.work.BackgroundWork
import com.vibewatch.wallaby.data.ReaderSettings
import kotlinx.coroutines.launch
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import com.vibewatch.wallaby.diagnostics.AppDiagnostics
import java.util.TimeZone

/**
 * The phone's settings (offline storage) and the reader's settings on the instance that matter
 * here: archiving what was listened to, the daily briefing, translations, and usage counts.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(graph: AppGraph, onBack: () -> Unit, onFeeds: () -> Unit, bottomInset: Dp = 0.dp) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val preferences by graph.preferences.collectAsState()
    val offline = graph.offlineSettings
    var offlineEnabled by remember { mutableStateOf(offline.enabled) }
    var limit by remember { mutableIntStateOf(offline.limitMb) }
    var used by remember { mutableLongStateOf(graph.store.usedBytes()) }
    var confirmClear by remember { mutableStateOf(false) }
    var notifyBriefing by remember { mutableStateOf(BackgroundWork.notifyBriefing(context)) }
    var offerCopied by remember { mutableStateOf(CopiedLinks.enabled(context)) }
    var archiveRead by remember { mutableStateOf(ReaderSettings(context).archiveRead) }
    var lockOn by remember { mutableStateOf(context.wallaby.appLock.enabled) }
    var lockAfter by remember { mutableIntStateOf(context.wallaby.appLock.afterMinutes) }
    val askNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    /** Asks for notifications when the briefing would announce itself and Android 13+ has not allowed them yet. */
    fun askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
    BackHandler(onBack = onBack)
    LaunchedEffect(graph) { graph.loadPreferences() }

    fun save(changes: PreferenceChanges) {
        scope.launch {
            runCatching { graph.api.updatePreferences(changes) }
                .onSuccess(graph::preferencesChanged)
                .onFailure { snackbar.showSnackbar(it.message ?: "The setting could not be saved.") }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Settings") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        LazyColumn(Modifier.padding(padding).fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp + bottomInset)) {
            item { Section("Listening") }
            item {
                ToggleRow("Archive articles when finished", "After the voice reads an article to the end.", preferences?.autoArchiveListened == true, enabled = preferences != null) {
                    save(PreferenceChanges(autoArchiveListened = it))
                }
            }
            item { Section("Daily briefing") }
            item {
                val briefing = preferences?.briefing ?: BriefingSettings()
                Column {
                    ToggleRow("Make a briefing each morning", "A two-voice audio overview of your recent saves, first in your listen queue. Uses Studio credits.", briefing.enabled, enabled = preferences != null) {
                        save(PreferenceChanges(briefing = briefing.copy(enabled = it, timezone = TimeZone.getDefault().id)))
                        if (it && notifyBriefing) askForNotifications()
                    }
                    if (briefing.enabled) {
                        ToggleRow("Notify me", "When it’s ready, or why there isn’t one today.", notifyBriefing) {
                            notifyBriefing = it
                            BackgroundWork.setNotifyBriefing(context, it)
                            if (it) askForNotifications()
                        }
                        ChoiceRow("Time", briefing.time, listOf("05:30", "06:00", "06:30", "07:00", "07:30", "08:00", "09:00")) { save(PreferenceChanges(briefing = briefing.copy(time = it, timezone = TimeZone.getDefault().id))) }
                        ChoiceRow("Length", "${briefing.length} min", listOf("5 min", "10 min", "15 min")) { save(PreferenceChanges(briefing = briefing.copy(length = it.removeSuffix(" min").toInt()))) }
                        ChoiceRow("From", sourceLabel(briefing.source), listOf("Yesterday’s saves", "Newest unread")) {
                            save(PreferenceChanges(briefing = briefing.copy(source = if (it == "Newest unread") BriefingSource("unread", limit = 10) else BriefingSource("recent"))))
                        }
                    }
                }
            }
            item { Section("Highlight review") }
            item {
                val review = preferences?.review ?: ReviewSettings()
                Column {
                    ToggleRow("Today’s review", "A few of your highlights come back each day at the top of the library, a week after you make them.", review.enabled, enabled = preferences != null) {
                        save(PreferenceChanges(review = review.copy(enabled = it)))
                    }
                    if (review.enabled) {
                        ChoiceRow("Each day", "${review.perDay} highlights", listOf("3 highlights", "5 highlights", "10 highlights")) { save(PreferenceChanges(review = review.copy(perDay = it.substringBefore(" ").toInt()))) }
                        ToggleRow("In the briefing", "Close the daily briefing with one or two of them, at no extra cost.", review.inBriefing, enabled = preferences != null) {
                            save(PreferenceChanges(review = review.copy(inBriefing = it)))
                        }
                    }
                }
            }
            item { Section("App lock") }
            item {
                val lock = context.wallaby.appLock
                val canLock = AppLocks.available(context)
                Column {
                    ToggleRow(
                        "Lock Wallaby",
                        if (canLock) "Ask for your fingerprint, face or screen lock to open Wallaby. The recent apps screen shows no picture of it." else "Set a screen lock on this phone first.",
                        lockOn,
                        enabled = canLock || lockOn,
                    ) {
                        lockOn = it
                        lock.set(it)
                        AppLocks.save(context, lock)
                        (context as? com.vibewatch.wallaby.MainActivity)?.hideFromRecents(it)
                    }
                    if (lockOn) {
                        ChoiceRow("Lock", AppLock.label(lockAfter), AppLock.choices.map(AppLock::label)) { label ->
                            lockAfter = AppLock.choices.first { AppLock.label(it) == label }
                            lock.set(true, lockAfter)
                            AppLocks.save(context, lock)
                        }
                    }
                }
            }
            item { Section("Saving") }
            item {
                ToggleRow("Offer to save copied links", "When you come back with a new link copied, ask once whether to save it. Wallaby reads the clipboard only when it changed, and on Android 12 and later only when it holds a link.", offerCopied) {
                    offerCopied = it
                    CopiedLinks.setEnabled(context, it)
                }
            }
            item { Section("Reading") }
            item {
                ToggleRow("Archive articles read to the end", "Reach the end of an article and it moves to the archive. Either way, Archive and next at the end goes on to the next article in the list.", archiveRead) {
                    archiveRead = it
                    ReaderSettings(context).archiveRead = it
                }
            }
            item { Section("Subscriptions") }
            item {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(onClick = onFeeds).padding(horizontal = 24.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("Sites you follow", style = MaterialTheme.typography.bodyLarge)
                        Text("RSS and Atom feeds whose new posts arrive in your library. Follow a site from the share menu.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            item { Section("Offline") }
            item {
                ToggleRow("Keep articles for offline", "On Wi-Fi: your listen queue, then the newest unread and starred articles, with their voice.", offlineEnabled) {
                    offlineEnabled = it
                    offline.enabled = it
                    if (it) BackgroundWork.prefetchNow(context)
                }
            }
            item {
                ChoiceRow("Storage limit", "$limit MB", OfflineSettings.limits.map { "$it MB" }) {
                    limit = it.removeSuffix(" MB").toInt()
                    offline.limitMb = limit
                    graph.store.limitBytes = limit * 1024L * 1024L
                    graph.store.evict()
                    used = graph.store.usedBytes()
                }
            }
            item {
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Using ${"%.1f".format(used / 1024.0 / 1024.0)} MB", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { BackgroundWork.prefetchNow(context) }) { Text("Save now") }
                    OutlinedButton(onClick = { confirmClear = true }) { Text("Clear") }
                }
            }
            item { Section("Studio") }
            item {
                val language = preferences?.translationLanguage ?: "zh-CN"
                ChoiceRow("Translate into", languages[language] ?: language, languages.values.toList()) { label ->
                    languages.entries.firstOrNull { it.value == label }?.let { save(PreferenceChanges(translationLanguage = it.key)) }
                }
            }
            item { Section("Privacy") }
            item {
                ToggleRow("Share usage counts with my instance", "Minutes listened and features used, never article text. Only your instance’s administrator sees totals.", preferences?.usageMetrics != false, enabled = preferences != null) {
                    save(PreferenceChanges(usageMetrics = it))
                }
            }
            item { Section("About") }
            item {
                val clipboard = LocalClipboardManager.current
                ActionRow("Copy diagnostics", "Versions, changes waiting to be sent, the last crash and recent log lines, to paste into a bug report. No article text, no token.") {
                    scope.launch {
                        clipboard.setText(AnnotatedString(AppDiagnostics.report(context, graph.library)))
                        snackbar.showSnackbar("Diagnostics copied")
                    }
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear offline data?") },
            text = { Text("Articles and voice saved on this phone are removed. Your library on the instance is not changed.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmClear = false
                    // Changes not yet sent are kept and still go out.
                    val pending = graph.store.changes()
                    graph.store.clear()
                    graph.store.putChanges(pending)
                    used = graph.store.usedBytes()
                }) { Text("Clear") }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
        )
    }
}

private val languages = linkedMapOf(
    "zh-CN" to "Chinese (Simplified)", "zh-TW" to "Chinese (Traditional)", "ja" to "Japanese", "ko" to "Korean",
    "es" to "Spanish", "fr" to "French", "de" to "German", "pt" to "Portuguese", "en" to "English",
)

private fun sourceLabel(source: BriefingSource) = if (source.kind == "unread") "Newest unread" else "Yesterday’s saves"

@Composable
private fun Section(title: String) {
    Column {
        HorizontalDivider(Modifier.padding(top = 8.dp))
        Text(title.uppercase(), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 24.dp, top = 16.dp, bottom = 4.dp))
    }
}

@Composable
private fun ToggleRow(title: String, detail: String, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp)
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = 24.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
private fun ActionRow(title: String, detail: String, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(min = 64.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 24.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, style = MaterialTheme.typography.bodyLarge)
        Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun ChoiceRow(title: String, value: String, options: List<String>, onChoose: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        androidx.compose.foundation.layout.Box {
            TextButton(onClick = { open = true }) { Text(value) }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEach { option -> DropdownMenuItem(text = { Text(option) }, onClick = { open = false; onChoose(option) }) }
            }
        }
    }
}
