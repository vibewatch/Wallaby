package com.vibewatch.wallaby.ui

import androidx.compose.ui.res.stringResource
import com.vibewatch.wallaby.R
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.view.textclassifier.TextClassifier
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.edit

/**
 * Offering to save a link the reader copied. The clipboard is read only when it changed since the
 * last look and, where Android says what it holds (12 and later), only when that is a link: reading
 * it makes Android tell the reader, and copied text is none of Wallaby's business otherwise.
 */
object CopiedLinks {
    private fun preferences(context: Context) = context.getSharedPreferences("copied-links", Context.MODE_PRIVATE)

    fun enabled(context: Context): Boolean = preferences(context).getBoolean("offer", true)

    fun setEnabled(context: Context, on: Boolean) = preferences(context).edit { putBoolean("offer", on) }

    /** What was copied, when it is new and may be a link; null without reading it otherwise. Call with window focus. */
    fun newlyCopied(context: Context): String? {
        if (!enabled(context)) return null
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return null
        val description = clipboard.primaryClipDescription ?: return null
        val stamp = description.timestamp
        if (stamp == preferences(context).getLong("seen", 0L)) return null
        preferences(context).edit { putLong("seen", stamp) }
        if (!description.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) && !description.hasMimeType(ClipDescription.MIMETYPE_TEXT_URILIST)) return null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            description.classificationStatus == ClipDescription.CLASSIFICATION_COMPLETE &&
            description.getConfidenceScore(TextClassifier.TYPE_URL) < 0.5f
        ) return null
        return clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
    }
}

@Composable
fun CopiedLinkOffer(link: String, onSave: () -> Unit, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    ElevatedCard(modifier.fillMaxWidth().padding(horizontal = 12.dp).testTag("copied-link")) {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp)) {
            Text(stringResource(R.string.copied_link_title), style = MaterialTheme.typography.titleSmall)
            Text(link, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.copied_link_not_now)) }
                Button(onClick = onSave) { Text(stringResource(R.string.action_save)) }
            }
        }
    }
}
