package com.vibewatch.wallaby

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.data.ConnectionStore
import com.vibewatch.wallaby.data.WallabyApi
import com.vibewatch.wallaby.data.sharedLink
import com.vibewatch.wallaby.ui.WallabyTheme
import kotlinx.coroutines.delay

/** "Share → Wallaby" from any app: saves the shared link and gets out of the way. */
class ShareActivity : ComponentActivity() {
    private sealed interface Outcome {
        data object Saving : Outcome
        data class Saved(val title: String, val existing: Boolean) : Outcome
        data class Problem(val message: String, val connect: Boolean = false) : Outcome
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = sharedLink(intent.getStringExtra(Intent.EXTRA_TEXT)) ?: sharedLink(intent.dataString)
        val connection = ConnectionStore(this).load()
        setContent {
            WallabyTheme {
                var outcome by remember { mutableStateOf<Outcome>(Outcome.Saving) }
                LaunchedEffect(Unit) {
                    outcome = when {
                        connection == null -> Outcome.Problem("Connect Wallaby to your instance first.", connect = true)
                        link == null -> Outcome.Problem("There is no web link in what was shared.")
                        else -> runCatching { WallabyApi(connection).save(link) }.fold(
                            onSuccess = { Outcome.Saved(it.entry.title, existing = !it.created) },
                            onFailure = { Outcome.Problem(it.message ?: "The link could not be saved.") },
                        )
                    }
                    if (outcome is Outcome.Saved) { delay(1_800); finish() }
                }
                // A tap outside the card dismisses it, once the save is no longer in flight.
                Box(
                    Modifier.fillMaxSize().clickable(interactionSource = null, indication = null, enabled = outcome != Outcome.Saving) { finish() }.padding(24.dp),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    Card(Modifier.fillMaxWidth().clickable(interactionSource = null, indication = null) {}) {
                        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            when (val current = outcome) {
                                Outcome.Saving -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                                    Text("Saving to Wallaby…")
                                }
                                is Outcome.Saved -> {
                                    Text(if (current.existing) "Already in your library" else "Saved to Wallaby", fontWeight = FontWeight.SemiBold)
                                    Text(current.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                        TextButton(onClick = { open() }) { Text("Open") }
                                        TextButton(onClick = { finish() }) { Text("Done") }
                                    }
                                }
                                is Outcome.Problem -> {
                                    Text(current.message)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                        if (current.connect) TextButton(onClick = { open() }) { Text("Open Wallaby") }
                                        TextButton(onClick = { finish() }) { Text("Close") }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun open() {
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
        finish()
    }
}
