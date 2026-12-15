package com.vibewatch.wallaby.ui

import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import android.content.res.Resources
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vibewatch.wallaby.R
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.absoluteValue

/** Wallaby's open-book mark on its terracotta tile. */
@Composable
fun BrandMark(size: Dp = 40.dp) {
    Box(
        Modifier.size(size).clip(RoundedCornerShape(size * 0.3f))
            .background(Brush.linearGradient(listOf(Color(0xFFD0674A), Terracotta, Color(0xFF8E3A24)))),
        contentAlignment = Alignment.Center,
    ) {
        Image(painterResource(R.drawable.ic_launcher_foreground), contentDescription = null, modifier = Modifier.size(size * 1.5f))
    }
}

private val monogramColors = listOf(
    Color(0xFFB74E32), Color(0xFF5E7D63), Color(0xFFB8862F), Color(0xFF4F6D8A),
    Color(0xFF8A5A83), Color(0xFF3F7F7A), Color(0xFF9C5B3B), Color(0xFF6B6B3A),
)

/** A small, stable, colored initial standing in for a site's icon. */
@Composable
fun SiteMonogram(domain: String?, size: Dp = 20.dp) {
    val name = domain?.removePrefix("www.").orEmpty()
    val color = monogramColors[name.hashCode().absoluteValue % monogramColors.size]
    Box(Modifier.size(size).clip(CircleShape).background(color), contentAlignment = Alignment.Center) {
        Text(
            name.firstOrNull()?.uppercase() ?: "•",
            color = Color.White,
            fontSize = (size.value * 0.55f).sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            // Centre the capital in the circle rather than leaving room for descenders below it.
            style = TextStyle(
                lineHeight = (size.value * 0.55f).sp,
                lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.Both),
                platformStyle = PlatformTextStyle(includeFontPadding = false),
            ),
        )
    }
}

@Composable
fun TagPill(label: String) {
    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.7f)) {
        Text(
            "#$label",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

/** A friendly, centered message with an icon, used for empty and error states. */
@Composable
fun EmptyState(icon: ImageVector, title: String, body: String, action: String? = null, onAction: (() -> Unit)? = null, modifier: Modifier = Modifier) {
    Column(
        modifier.fillMaxSize().padding(horizontal = 40.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(104.dp).clip(CircleShape)
                .background(Brush.radialGradient(listOf(MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.surfaceContainer))),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(44.dp))
        }
        Spacer(Modifier.height(24.dp))
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
        Spacer(Modifier.height(8.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        if (action != null && onAction != null) {
            Spacer(Modifier.height(20.dp))
            FilledTonalButton(onClick = onAction) { Text(action) }
        }
    }
}

/**
 * A shimmering stand-in for an article card while the library loads. The shimmer only changes the
 * layer's alpha, so each frame is redrawn from the same picture: nothing is composed or laid out again.
 */
@Composable
fun SkeletonCard() {
    val transition = rememberInfiniteTransition(label = "skeleton")
    val shimmer = transition.animateFloat(0.35f, 0.8f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse), label = "shimmer")
    val tone = MaterialTheme.colorScheme.surfaceContainerHighest
    Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(16.dp).graphicsLayer { alpha = shimmer.value }, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(Modifier.width(120.dp).height(12.dp).clip(CircleShape).background(tone))
                Box(Modifier.fillMaxWidth().height(18.dp).clip(CircleShape).background(tone))
                Box(Modifier.fillMaxWidth(0.7f).height(18.dp).clip(CircleShape).background(tone))
                Box(Modifier.fillMaxWidth(0.9f).height(12.dp).clip(CircleShape).background(tone))
            }
            Box(Modifier.size(84.dp).clip(MaterialTheme.shapes.medium).background(tone))
        }
    }
}

/** "Just now", "3 h ago", "Yesterday", "4 d ago", then the date: how long an article has waited. */
fun savedAgo(resources: Resources, createdAt: String, now: Instant = Instant.now()): String? {
    val saved = runCatching { Instant.parse(createdAt) }.getOrNull() ?: return null
    val elapsed = Duration.between(saved, now)
    return when {
        elapsed.toMinutes() < 1 -> resources.getString(R.string.saved_just_now)
        elapsed.toMinutes() < 60 -> resources.getString(R.string.saved_minutes_ago, elapsed.toMinutes().toInt())
        elapsed.toHours() < 24 -> resources.getString(R.string.saved_hours_ago, elapsed.toHours().toInt())
        elapsed.toDays() < 2 -> resources.getString(R.string.saved_yesterday)
        elapsed.toDays() < 7 -> resources.getString(R.string.saved_days_ago, elapsed.toDays().toInt())
        else -> DateTimeFormatter.ofPattern("MMM d").withZone(ZoneId.systemDefault()).format(saved)
    }
}

