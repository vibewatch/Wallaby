package com.vibewatch.wallaby

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.api.sharedLink
import com.vibewatch.wallaby.ui.BrandMark
import com.vibewatch.wallaby.ui.RemoteImage
import com.vibewatch.wallaby.ui.SiteMonogram
import com.vibewatch.wallaby.ui.WallabyTheme
import com.vibewatch.wallaby.ui.previewAddress
import com.vibewatch.wallaby.core.api.readingTimeLabel
import kotlinx.coroutines.delay

/** "Share → Wallaby" from any app: saves the shared link and gets out of the way. */
class ShareActivity : ComponentActivity() {
    private sealed interface Outcome {
        data object Saving : Outcome
        data class Saved(val entry: Entry, val existing: Boolean) : Outcome
        data class Problem(val title: String, val message: String, val connect: Boolean = false) : Outcome
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = sharedLink(intent.getStringExtra(Intent.EXTRA_TEXT)) ?: sharedLink(intent.dataString)
        val connection = ConnectionStore(this).load()
        setContent {
            WallabyTheme {
                var outcome by remember { mutableStateOf<Outcome>(Outcome.Saving) }
                var held by remember { mutableStateOf(false) }
                LaunchedEffect(Unit) {
                    outcome = when {
                        connection == null -> Outcome.Problem("Not connected yet", "Connect Wallaby to your instance first, then share again.", connect = true)
                        link == null -> Outcome.Problem("No link to save", "There is no web address in what was shared.")
                        else -> runCatching { WallabyApi(connection).save(link) }.fold(
                            onSuccess = { Outcome.Saved(it.entry, existing = !it.created) },
                            onFailure = { Outcome.Problem("Couldn’t save", it.message ?: "The link could not be saved.") },
                        )
                    }
                    // Dismiss on its own after a moment, unless the reader has touched the card.
                    if (outcome is Outcome.Saved) { delay(6_000); if (!held) finish() }
                }
                // A tap outside the card dismisses it, once the save is no longer in flight.
                Box(
                    Modifier.fillMaxSize()
                        .clickable(interactionSource = null, indication = null, enabled = outcome != Outcome.Saving) { finish() },
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Surface(
                        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        modifier = Modifier.fillMaxWidth().clickable(interactionSource = null, indication = null) { held = true },
                    ) {
                        Column(Modifier.padding(24.dp).navigationBarsPadding(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                BrandMark(28.dp)
                                Text("Wallaby", style = MaterialTheme.typography.titleMedium)
                            }
                            AnimatedContent(outcome, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "outcome") { current ->
                                when (current) {
                                    Outcome.Saving -> Status(null, "Saving to your library…", link?.let { runCatching { java.net.URI(it).host }.getOrNull() })
                                    is Outcome.Saved -> Saved(current.entry, current.existing, connection?.baseUrl.orEmpty())
                                    is Outcome.Problem -> Status(if (current.connect) Icons.Rounded.LinkOff else Icons.Rounded.ErrorOutline, current.title, current.message, error = true)
                                }
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                when (val current = outcome) {
                                    Outcome.Saving -> {}
                                    is Outcome.Saved -> {
                                        OutlinedButton(onClick = { finish() }, modifier = Modifier.weight(1f)) { Text("Done") }
                                        Button(onClick = { open(current.entry.id) }, modifier = Modifier.weight(1f)) { Text("Read now") }
                                    }
                                    is Outcome.Problem -> {
                                        OutlinedButton(onClick = { finish() }, modifier = Modifier.weight(1f)) { Text("Close") }
                                        if (current.connect) Button(onClick = { open(null) }, modifier = Modifier.weight(1f)) { Text("Open Wallaby") }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun open(entryId: String?) {
        val intent = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        if (entryId != null) intent.putExtra(MainActivity.EXTRA_ENTRY, entryId)
        startActivity(intent)
        finish()
    }
}

@Composable
private fun Status(icon: ImageVector?, title: String, detail: String?, error: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Box(
            Modifier.size(48.dp).clip(CircleShape).background(if (error) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.primaryContainer),
            contentAlignment = Alignment.Center,
        ) {
            if (icon == null) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp)
            else Icon(icon, null, tint = if (error) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onPrimaryContainer)
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            detail?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

@Composable
private fun Saved(entry: Entry, existing: Boolean, baseUrl: String) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            var shown by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) { shown = true }
            Box(Modifier.size(48.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondary), contentAlignment = Alignment.Center) {
                AnimatedContent(shown, transitionSpec = { scaleIn(spring(Spring.DampingRatioMediumBouncy)) togetherWith fadeOut() }, label = "check") { visible ->
                    if (visible) Icon(Icons.Rounded.Check, null, tint = MaterialTheme.colorScheme.onSecondary, modifier = Modifier.size(28.dp))
                }
            }
            Column(Modifier.weight(1f)) {
                Text(if (existing) "Already in your library" else "Saved to your library", style = MaterialTheme.typography.titleMedium)
                Text(
                    if (entry.extractionFailed) "Only part of the page could be read." else "Ready whenever you are.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (entry.extractionFailed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerHigh) {
            Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                val image = previewAddress(baseUrl, entry.previewImage)
                if (image != null) {
                    RemoteImage(image, Modifier.size(56.dp).clip(MaterialTheme.shapes.small), targetWidth = 200) {
                        Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainerHighest))
                    }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(entry.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        SiteMonogram(entry.domain, 14.dp)
                        Text(
                            listOfNotNull(entry.domain?.removePrefix("www."), readingTimeLabel(entry.readingTime)).joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
        Spacer(Modifier.height(0.dp))
    }
}
