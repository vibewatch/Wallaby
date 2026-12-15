package com.vibewatch.wallaby.ui

import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalResources
import com.vibewatch.wallaby.R
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.selected as selectedState
import androidx.compose.foundation.BorderStroke
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.OfflinePin
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.core.api.Entry

/** One saved article in the library: source, title, a line of summary, and a thumbnail when it has one. */
@Composable
@OptIn(ExperimentalFoundationApi::class)
fun ArticleCard(entry: Entry, baseUrl: String, onClick: () -> Unit, modifier: Modifier = Modifier, offline: Boolean = false, onLongClick: (() -> Unit)? = null, selected: Boolean? = null) {
    val image = remember(baseUrl, entry.previewImage) { previewAddress(baseUrl, entry.previewImage) }
    val savedOffline = stringResource(R.string.cards_saved_offline)
    Surface(
        shape = MaterialTheme.shapes.large,
        color = if (selected == true) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surfaceContainerLow,
        border = if (selected == true) BorderStroke(2.dp, MaterialTheme.colorScheme.primary) else null,
        tonalElevation = 0.dp,
        shadowElevation = 1.dp,
        modifier = modifier.fillMaxWidth().clip(MaterialTheme.shapes.large)
            .combinedClickable(
                onClick = onClick,
                onClickLabel = when (selected) { null -> null; true -> stringResource(R.string.cards_deselect); false -> stringResource(R.string.cards_select) },
                onLongClick = onLongClick,
                onLongClickLabel = if (onLongClick != null && selected == null) stringResource(R.string.cards_more_actions) else null,
            )
            .semantics {
                if (offline) stateDescription = savedOffline
                if (selected != null) selectedState = selected
            }
            .testTag("entry"),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                if (selected == true) Icon(Icons.Rounded.CheckCircle, null, tint = MaterialTheme.colorScheme.primary)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    SourceLine(entry, offline)
                    Text(
                        entry.title,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                    entry.summary?.let {
                        Text(
                            it,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (image != null) {
                    RemoteImage(
                        image,
                        Modifier.size(width = 88.dp, height = 96.dp).clip(MaterialTheme.shapes.medium),
                        targetWidth = 300,
                        placeholder = { Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainerHigh)) },
                    )
                }
            }
            Footer(entry)
        }
    }
}

@Composable
private fun SourceLine(entry: Entry, offline: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SiteMonogram(entry.domain, 18.dp)
        Text(
            listOfNotNull(entry.domain?.removePrefix("www."), entry.lengthLabel).joinToString("  ·  "),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (offline) Icon(Icons.Rounded.OfflinePin, stringResource(R.string.cards_saved_offline), tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
        if (entry.starred) Icon(Icons.Rounded.Star, stringResource(R.string.state_starred), tint = MaterialTheme.colorScheme.tertiary, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun Footer(entry: Entry) {
    val inProgress = entry.readingProgress in 0.03..0.97
    val resources = LocalResources.current
    val saved = remember(entry.createdAt, resources) { savedAgo(resources, entry.createdAt) }
    if (entry.tags.isEmpty() && !inProgress && !entry.extractionFailed) {
        saved?.let {
            Spacer(Modifier.height(10.dp))
            Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline)
        }
        return
    }
    Spacer(Modifier.height(12.dp))
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        entry.tags.take(2).forEach { TagPill(it) }
        if (entry.tags.size > 2) Text("+${entry.tags.size - 2}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (entry.extractionFailed) {
            Icon(Icons.Rounded.ErrorOutline, null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(14.dp))
            Text(stringResource(R.string.cards_partial_copy), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.weight(1f))
        if (inProgress) {
            LinearProgressIndicator(
                progress = { entry.readingProgress.toFloat() },
                strokeCap = StrokeCap.Round,
                trackColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                gapSize = 0.dp,
                drawStopIndicator = {},
                modifier = Modifier.width(56.dp).height(4.dp),
            )
            Text("${(entry.readingProgress * 100).toInt()}%", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
        } else {
            saved?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline) }
        }
    }
}
