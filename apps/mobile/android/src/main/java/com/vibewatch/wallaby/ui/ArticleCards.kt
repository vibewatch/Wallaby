package com.vibewatch.wallaby.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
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
import com.vibewatch.wallaby.core.api.readingTimeLabel

/** One saved article in the library: source, title, a line of summary, and a thumbnail when it has one. */
@Composable
@OptIn(ExperimentalFoundationApi::class)
fun ArticleCard(entry: Entry, baseUrl: String, onClick: () -> Unit, modifier: Modifier = Modifier, offline: Boolean = false, onLongClick: (() -> Unit)? = null) {
    val image = previewAddress(baseUrl, entry.previewImage)
    Surface(
        shape = MaterialTheme.shapes.large,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        tonalElevation = 0.dp,
        shadowElevation = 1.dp,
        modifier = modifier.fillMaxWidth().clip(MaterialTheme.shapes.large)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = if (onLongClick != null) "More actions" else null)
            .semantics { if (offline) stateDescription = "Saved for offline" }
            .testTag("entry"),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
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
            listOfNotNull(entry.domain?.removePrefix("www."), readingTimeLabel(entry.readingTime)).joinToString("  ·  "),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (offline) Icon(Icons.Rounded.OfflinePin, "Saved for offline", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))
        if (entry.starred) Icon(Icons.Rounded.Star, "Starred", tint = MaterialTheme.colorScheme.tertiary, modifier = Modifier.size(16.dp))
    }
}

@Composable
private fun Footer(entry: Entry) {
    val inProgress = entry.readingProgress in 0.03..0.97
    if (entry.tags.isEmpty() && !inProgress && !entry.extractionFailed) {
        savedAgo(entry.createdAt)?.let {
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
            Text("Partial copy", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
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
            savedAgo(entry.createdAt)?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.outline) }
        }
    }
}

/** The article left half-read, given pride of place at the top of Unread. */
@Composable
fun ContinueReadingCard(entry: Entry, baseUrl: String, onClick: () -> Unit) {
    val image = previewAddress(baseUrl, entry.previewImage)
    Surface(onClick = onClick, shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.inverseSurface, modifier = Modifier.fillMaxWidth().height(196.dp)) {
        Box {
            RemoteImage(image, Modifier.fillMaxSize(), targetWidth = 900) {
                Box(Modifier.fillMaxSize().background(Brush.linearGradient(listOf(Color(0xFF8E3A24), Terracotta, Color(0xFFD49A3A)))))
            }
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.05f), Color.Black.copy(alpha = 0.78f)))))
            Column(Modifier.align(Alignment.BottomStart).padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Rounded.History, null, tint = Color.White.copy(alpha = 0.85f), modifier = Modifier.size(16.dp))
                    Text("CONTINUE READING", style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = 0.85f), fontWeight = FontWeight.Bold)
                }
                Text(entry.title, style = MaterialTheme.typography.titleLarge, color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LinearProgressIndicator(
                        progress = { entry.readingProgress.toFloat() },
                        color = Color.White,
                        trackColor = Color.White.copy(alpha = 0.25f),
                        strokeCap = StrokeCap.Round,
                        gapSize = 0.dp,
                        drawStopIndicator = {},
                        modifier = Modifier.weight(1f).height(4.dp),
                    )
                    Text("${(entry.readingProgress * 100).toInt()}%", style = MaterialTheme.typography.labelMedium, color = Color.White)
                    Box(Modifier.size(32.dp).clip(CircleShape).background(Color.White), contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowForward, "Resume", tint = Terracotta, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}
