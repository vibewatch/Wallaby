package com.vibewatch.wallaby.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Replay
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.core.api.ReviewItem
import com.vibewatch.wallaby.core.api.ReviewResult

/** "Today's review": a few old highlights to mark remembered, or to see again soon. */
@Composable
fun ReviewCard(items: List<ReviewItem>, onOpen: (ReviewItem) -> Unit, onAnswer: (ReviewItem, ReviewResult) -> Unit) {
    Surface(shape = MaterialTheme.shapes.extraLarge, color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth().testTag("review")) {
        Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column {
                Text("Today’s review", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text("${items.size} ${if (items.size == 1) "highlight" else "highlights"} from your reading", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            items.forEachIndexed { index, item ->
                if (index > 0) HorizontalDivider()
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(Modifier.clickable(onClickLabel = "Open the highlight") { onOpen(item) }) {
                        Box(Modifier.width(3.dp).height(48.dp).background(Color(0xFFF4D35E)))
                        Column(Modifier.padding(start = 10.dp)) {
                            Text(item.annotation.quote, style = MaterialTheme.typography.bodyLarge, fontFamily = FontFamily.Serif, maxLines = 6, overflow = TextOverflow.Ellipsis)
                            item.annotation.note?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            Text(listOfNotNull(item.entry.title, item.entry.domain?.removePrefix("www.")).joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                        OutlinedButton(onClick = { onAnswer(item, ReviewResult.Again) }, modifier = Modifier.semantics { contentDescription = "See again soon" }) {
                            Icon(Icons.Rounded.Replay, null, Modifier.padding(end = 6.dp))
                            Text("See again")
                        }
                        OutlinedButton(onClick = { onAnswer(item, ReviewResult.Remembered) }, modifier = Modifier.semantics { contentDescription = "Remembered" }) {
                            Icon(Icons.Rounded.Check, null, Modifier.padding(end = 6.dp))
                            Text("Remembered")
                        }
                    }
                }
            }
        }
    }
}
