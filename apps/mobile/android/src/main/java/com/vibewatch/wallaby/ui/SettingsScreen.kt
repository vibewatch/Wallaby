package com.vibewatch.wallaby.ui

import androidx.lifecycle.compose.collectAsStateWithLifecycle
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
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.R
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
    val resources = LocalResources.current
    val preferences by graph.preferences.collectAsStateWithLifecycle()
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
                .onFailure { snackbar.showSnackbar(it.message ?: resources.getString(R.string.settings_save_failed)) }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.settings_title)) },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, stringResource(R.string.action_back)) } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        containerColor = MaterialTheme.colorScheme.background,
    ) { padding ->
        LazyColumn(Modifier.padding(padding).fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp + bottomInset)) {
            item { Section(stringResource(R.string.settings_section_listening)) }
            item {
                ToggleRow(stringResource(R.string.settings_archive_listened), stringResource(R.string.settings_archive_listened_detail), preferences?.autoArchiveListened == true, enabled = preferences != null) {
                    save(PreferenceChanges(autoArchiveListened = it))
                }
            }
            item { Section(stringResource(R.string.settings_section_briefing)) }
            item {
                val briefing = preferences?.briefing ?: BriefingSettings()
                Column {
                    ToggleRow(stringResource(R.string.settings_briefing_enabled), stringResource(R.string.settings_briefing_enabled_detail), briefing.enabled, enabled = preferences != null) {
                        save(PreferenceChanges(briefing = briefing.copy(enabled = it, timezone = TimeZone.getDefault().id)))
                        if (it && notifyBriefing) askForNotifications()
                    }
                    if (briefing.enabled) {
                        ToggleRow(stringResource(R.string.settings_briefing_notify), stringResource(R.string.settings_briefing_notify_detail), notifyBriefing) {
                            notifyBriefing = it
                            BackgroundWork.setNotifyBriefing(context, it)
                            if (it) askForNotifications()
                        }
                        ChoiceRow(stringResource(R.string.settings_briefing_time), briefing.time, listOf("05:30", "06:00", "06:30", "07:00", "07:30", "08:00", "09:00"), { it }) { save(PreferenceChanges(briefing = briefing.copy(time = it, timezone = TimeZone.getDefault().id))) }
                        ChoiceRow(stringResource(R.string.settings_briefing_length), briefing.length, listOf(5, 10, 15), { stringResource(R.string.settings_minutes, it) }) { save(PreferenceChanges(briefing = briefing.copy(length = it))) }
                        ChoiceRow(stringResource(R.string.settings_briefing_from), briefing.source.kind == "unread", listOf(false, true), { stringResource(if (it) R.string.settings_briefing_unread else R.string.settings_briefing_recent) }) {
                            save(PreferenceChanges(briefing = briefing.copy(source = if (it) BriefingSource("unread", limit = 10) else BriefingSource("recent"))))
                        }
                    }
                }
            }
            item { Section(stringResource(R.string.settings_section_review)) }
            item {
                val review = preferences?.review ?: ReviewSettings()
                Column {
                    ToggleRow(stringResource(R.string.settings_review_enabled), stringResource(R.string.settings_review_enabled_detail), review.enabled, enabled = preferences != null) {
                        save(PreferenceChanges(review = review.copy(enabled = it)))
                    }
                    if (review.enabled) {
                        ChoiceRow(stringResource(R.string.settings_review_per_day), review.perDay, listOf(3, 5, 10), { pluralStringResource(R.plurals.settings_review_highlights, it, it) }) { save(PreferenceChanges(review = review.copy(perDay = it))) }
                        ToggleRow(stringResource(R.string.settings_review_in_briefing), stringResource(R.string.settings_review_in_briefing_detail), review.inBriefing, enabled = preferences != null) {
                            save(PreferenceChanges(review = review.copy(inBriefing = it)))
                        }
                    }
                }
            }
            item { Section(stringResource(R.string.settings_section_lock)) }
            item {
                val lock = context.wallaby.appLock
                val canLock = AppLocks.available(context)
                Column {
                    ToggleRow(
                        stringResource(R.string.settings_lock),
                        stringResource(if (canLock) R.string.settings_lock_detail else R.string.settings_lock_unavailable),
                        lockOn,
                        enabled = canLock || lockOn,
                    ) {
                        lockOn = it
                        lock.set(it)
                        AppLocks.save(context, lock)
                        (context as? com.vibewatch.wallaby.MainActivity)?.hideFromRecents(it)
                    }
                    if (lockOn) {
                        ChoiceRow(stringResource(R.string.settings_lock_after), lockAfter, AppLock.choices, { AppLock.label(it) }) { choice ->
                            lockAfter = choice
                            lock.set(true, lockAfter)
                            AppLocks.save(context, lock)
                        }
                    }
                }
            }
            item { Section(stringResource(R.string.settings_section_saving)) }
            item {
                ToggleRow(stringResource(R.string.settings_copied_links), stringResource(R.string.settings_copied_links_detail), offerCopied) {
                    offerCopied = it
                    CopiedLinks.setEnabled(context, it)
                }
            }
            item { Section(stringResource(R.string.settings_section_reading)) }
            item {
                ToggleRow(stringResource(R.string.settings_archive_read), stringResource(R.string.settings_archive_read_detail), archiveRead) {
                    archiveRead = it
                    ReaderSettings(context).archiveRead = it
                }
            }
            item { Section(stringResource(R.string.settings_section_subscriptions)) }
            item {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 64.dp).clickable(onClick = onFeeds).padding(horizontal = 24.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.settings_feeds), style = MaterialTheme.typography.bodyLarge)
                        Text(stringResource(R.string.settings_feeds_detail), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            item { Section(stringResource(R.string.settings_section_offline)) }
            item {
                ToggleRow(stringResource(R.string.settings_offline), stringResource(R.string.settings_offline_detail), offlineEnabled) {
                    offlineEnabled = it
                    offline.enabled = it
                    if (it) BackgroundWork.prefetchNow(context)
                }
            }
            item {
                ChoiceRow(stringResource(R.string.settings_storage_limit), limit, OfflineSettings.limits, { stringResource(R.string.settings_megabytes, it) }) {
                    limit = it
                    offline.limitMb = limit
                    graph.store.limitBytes = limit * 1024L * 1024L
                    graph.store.evict()
                    used = graph.store.usedBytes()
                }
            }
            item {
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.settings_storage_used, used / 1024.0 / 1024.0), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { BackgroundWork.prefetchNow(context) }) { Text(stringResource(R.string.settings_save_now)) }
                    OutlinedButton(onClick = { confirmClear = true }) { Text(stringResource(R.string.settings_clear)) }
                }
            }
            item { Section(stringResource(R.string.settings_section_studio)) }
            item {
                val language = preferences?.translationLanguage ?: "zh-CN"
                ChoiceRow(stringResource(R.string.settings_translate_into), language, languages.keys.toList(), { languages[it]?.let { name -> stringResource(name) } ?: it }) {
                    save(PreferenceChanges(translationLanguage = it))
                }
            }
            item { Section(stringResource(R.string.settings_section_privacy)) }
            item {
                ToggleRow(stringResource(R.string.settings_usage), stringResource(R.string.settings_usage_detail), preferences?.usageMetrics != false, enabled = preferences != null) {
                    save(PreferenceChanges(usageMetrics = it))
                }
            }
            item { Section(stringResource(R.string.settings_section_about)) }
            item {
                val clipboard = LocalClipboardManager.current
                val copied = stringResource(R.string.settings_diagnostics_copied)
                ActionRow(stringResource(R.string.settings_copy_diagnostics), stringResource(R.string.settings_copy_diagnostics_detail)) {
                    scope.launch {
                        clipboard.setText(AnnotatedString(AppDiagnostics.report(context, graph.library)))
                        snackbar.showSnackbar(copied)
                    }
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text(stringResource(R.string.settings_clear_title)) },
            text = { Text(stringResource(R.string.settings_clear_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmClear = false
                    // Changes not yet sent are kept and still go out.
                    graph.library.clearKeepingChanges()
                    used = graph.store.usedBytes()
                }) { Text(stringResource(R.string.settings_clear)) }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text(stringResource(R.string.action_cancel)) } },
        )
    }
}

private val languages = linkedMapOf(
    "zh-CN" to R.string.settings_language_zh_cn, "zh-TW" to R.string.settings_language_zh_tw, "ja" to R.string.settings_language_ja, "ko" to R.string.settings_language_ko,
    "es" to R.string.settings_language_es, "fr" to R.string.settings_language_fr, "de" to R.string.settings_language_de, "pt" to R.string.settings_language_pt, "en" to R.string.settings_language_en,
)

@Composable
private fun Section(title: String) {
    Column {
        HorizontalDivider(Modifier.padding(top = 8.dp))
        Text(title.uppercase(), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 24.dp, top = 16.dp, bottom = 4.dp).semantics { heading() })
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
private fun <T> ChoiceRow(title: String, value: T, options: List<T>, label: @Composable (T) -> String, onChoose: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 24.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        androidx.compose.foundation.layout.Box {
            TextButton(onClick = { open = true }) { Text(label(value)) }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEach { option -> DropdownMenuItem(text = { Text(label(option)) }, onClick = { open = false; onChoose(option) }) }
            }
        }
    }
}
