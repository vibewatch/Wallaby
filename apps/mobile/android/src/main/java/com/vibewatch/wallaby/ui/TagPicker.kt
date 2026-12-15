package com.vibewatch.wallaby.ui

import androidx.compose.ui.res.stringResource
import com.vibewatch.wallaby.R
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.core.api.LibraryTag
import com.vibewatch.wallaby.core.library.Tags
import com.vibewatch.wallaby.core.offline.Library

/**
 * Chooses tags: the chosen ones as removable chips, a field for a new or existing one, and the
 * reader's tags to tap, most used first (narrowed to what is typed).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TagPicker(chosen: List<String>, all: List<LibraryTag>, onChange: (List<String>) -> Unit, modifier: Modifier = Modifier, suggestionLimit: Int = 12) {
    var typed by remember { mutableStateOf("") }
    fun addTyped() {
        if (typed.isNotBlank()) onChange(Tags.add(chosen, typed))
        typed = ""
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (chosen.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                chosen.forEach { label ->
                    InputChip(
                        selected = true,
                        onClick = { onChange(Tags.remove(chosen, label)) },
                        label = { Text("#$label") },
                        trailingIcon = { Icon(Icons.Rounded.Close, stringResource(R.string.tags_remove, label), Modifier.size(InputChipDefaults.IconSize)) },
                    )
                }
            }
        }
        OutlinedTextField(
            typed,
            { value ->
                // A comma finishes a tag, as on the web.
                if (value.endsWith(",")) { typed = value.dropLast(1); addTyped() } else typed = value
            },
            label = { Text(stringResource(R.string.tags_add_a_tag)) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { addTyped() }),
            trailingIcon = { if (typed.isNotBlank()) IconButton(onClick = ::addTyped) { Icon(Icons.Rounded.Add, stringResource(R.string.tags_add)) } },
            modifier = Modifier.fillMaxWidth().testTag("tag-field"),
        )
        val suggestions = Tags.suggestions(all, typed, chosen, suggestionLimit)
        if (suggestions.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                suggestions.forEach { tag ->
                    SuggestionChip(onClick = { onChange(Tags.add(chosen, tag.label)); typed = "" }, label = { Text("#${tag.label}") })
                }
            }
        }
    }
}

/** Edits an article's tags in a sheet; [onSave] gets the new list. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TagEditorSheet(title: String, current: List<String>, library: Library, onDismiss: () -> Unit, onSave: (List<String>) -> Unit) {
    var chosen by remember { mutableStateOf(current) }
    var all by remember { mutableStateOf<List<LibraryTag>>(emptyList()) }
    LaunchedEffect(Unit) { all = runCatching { library.tags() }.getOrDefault(emptyList()) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 24.dp).navigationBarsPadding().imePadding(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Column {
                Text(stringResource(R.string.tags_title), style = MaterialTheme.typography.titleLarge)
                Text(title, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
            TagPicker(chosen, all, onChange = { chosen = it })
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(onClick = onDismiss, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.action_cancel)) }
                Button(onClick = { onSave(chosen) }, enabled = chosen != current, modifier = Modifier.weight(1f).testTag("save-tags")) { Text(stringResource(R.string.action_save)) }
            }
        }
    }
}

/** Picks the tag the library shows, or all articles. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TagFilterSheet(selected: LibraryTag?, library: Library, onDismiss: () -> Unit, onSelect: (LibraryTag?) -> Unit) {
    var all by remember { mutableStateOf<List<LibraryTag>?>(null) }
    var typed by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { all = runCatching { library.tags() }.getOrDefault(emptyList()) }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.padding(bottom = 24.dp).navigationBarsPadding().imePadding()) {
            Text(stringResource(R.string.tags_filter_title), style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            val tags = all
            when {
                tags == null -> {}
                tags.isEmpty() -> Text(stringResource(R.string.tags_none), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(24.dp))
                else -> {
                    if (tags.size > 8) {
                        OutlinedTextField(typed, { typed = it }, label = { Text(stringResource(R.string.tags_find)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp))
                    }
                    if (selected != null) SheetAction(Icons.Rounded.Close, stringResource(R.string.tags_all_articles)) { onSelect(null) }
                    val shown = Tags.suggestions(tags, typed, emptyList(), limit = tags.size)
                    LazyColumn {
                        items(shown, key = { it.label }) { tag ->
                            ListItem(
                                headlineContent = { Text("#${tag.label}") },
                                trailingContent = { if (tag.entryCount > 0) Text(tag.entryCount.toString(), color = MaterialTheme.colorScheme.onSurfaceVariant) },
                                colors = ListItemDefaults.colors(containerColor = if (selected != null && Tags.same(tag.label, selected.label)) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow),
                                modifier = Modifier.clickable { onSelect(tag) },
                            )
                        }
                    }
                }
            }
        }
    }
}
