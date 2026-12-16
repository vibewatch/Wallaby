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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.RssFeed
import com.vibewatch.wallaby.core.api.WallabyException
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vibewatch.wallaby.app.wallaby
import android.net.Uri
import android.provider.OpenableColumns
import androidx.core.content.IntentCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.sharedLink
import com.vibewatch.wallaby.ui.BrandMark
import com.vibewatch.wallaby.ui.RemoteImage
import com.vibewatch.wallaby.ui.SiteMonogram
import com.vibewatch.wallaby.ui.WallabyTheme
import com.vibewatch.wallaby.ui.previewAddress
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.lifecycle.lifecycleScope
import androidx.compose.ui.focus.onFocusChanged
import com.vibewatch.wallaby.core.api.LibraryTag
import com.vibewatch.wallaby.core.library.Tags
import com.vibewatch.wallaby.ui.TagPicker
import com.vibewatch.wallaby.work.SyncWork

/** The launcher shortcut that saves the link on the clipboard. */
const val ACTION_SAVE_COPIED = "com.vibewatch.wallaby.action.SAVE_COPIED"

/**
 * "Share → Wallaby" from any app: saves the shared link or PDF and gets out of the way. Also "Save to
 * Wallaby" on selected text (the link in it), and the launcher shortcut that saves the copied link.
 */
class ShareActivity : ComponentActivity() {
    // Android only lets an app read the clipboard once its window has focus.
    private val copiedLink = kotlinx.coroutines.CompletableDeferred<String?>()

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus || copiedLink.isCompleted) return
        val clip = getSystemService(android.content.ClipboardManager::class.java)?.primaryClip
        copiedLink.complete(clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()?.let(::sharedLink))
    }

    private sealed interface Outcome {
        data object Saving : Outcome
        data class Saved(val entry: Entry, val existing: Boolean) : Outcome
        /** No connection: the link waits on the phone and goes to the library when back online. */
        data class Kept(val url: String) : Outcome
        data class Problem(val title: String, val message: String, val connect: Boolean = false) : Outcome
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Another app's content only: never a file path or this app's own files, which any app could
        // otherwise have it upload.
        val pdf = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
            ?.takeIf { intent.type == "application/pdf" && it.scheme == "content" && it.authority?.startsWith("$packageName.") != true }
        val copied = intent.action == ACTION_SAVE_COPIED
        val given = sharedLink(intent.getStringExtra(Intent.EXTRA_TEXT))
            ?: sharedLink(intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString())
            ?: sharedLink(intent.dataString)
        val graph = wallaby.graph
        val connection = graph?.connection
        // With App Lock on, the card says only that the link was saved: no title, tags or feed, which
        // anyone holding the unlocked-for-sharing phone could otherwise read.
        val locked = wallaby.appLock.enabled
        setContent {
            WallabyTheme {
                var outcome by remember { mutableStateOf<Outcome>(Outcome.Saving) }
                var link by remember { mutableStateOf(given) }
                var held by remember { mutableStateOf(false) }
                var chosen by remember { mutableStateOf<List<String>>(emptyList()) }
                var allTags by remember { mutableStateOf<List<LibraryTag>>(emptyList()) }
                var savingTags by remember { mutableStateOf(false) }
                var following by remember { mutableStateOf<String?>(null) }
                var followBusy by remember { mutableStateOf(false) }
                /** Follows the shared page's site by its RSS or Atom feed; says plainly when it has none. */
                fun follow(url: String) {
                    if (graph == null) return
                    held = true
                    followBusy = true
                    lifecycleScope.launch {
                        following = try {
                            val subscribed = graph.api.subscribe(url)
                            if (subscribed.created) getString(R.string.share_following, subscribed.feed.displayTitle) else getString(R.string.share_already_following, subscribed.feed.displayTitle)
                        } catch (problem: WallabyException) {
                            when (problem.code) {
                                "feed_not_found" -> getString(R.string.share_feed_not_found)
                                "feed_unavailable" -> getString(R.string.share_feed_unavailable)
                                else -> problem.message ?: getString(R.string.share_follow_failed)
                            }
                        }
                        followBusy = false
                    }
                }
                LaunchedEffect(graph) { if (graph != null && !locked) allTags = runCatching { graph.library.tags() }.getOrDefault(emptyList()) }
                /** Saves the tags picked on the card, added to any the article already has, then closes. */
                fun finishWithTags(entry: Entry) {
                    if (chosen.isEmpty() || graph == null) { finish(); return }
                    savingTags = true
                    lifecycleScope.launch {
                        runCatching { graph.library.setTags(entry, entry.tags + chosen) }
                            .onSuccess { finish() }
                            .onFailure { outcome = Outcome.Problem(getString(R.string.share_tags_failed_title), it.message ?: getString(R.string.share_tags_failed)); savingTags = false }
                    }
                }
                LaunchedEffect(Unit) {
                    if (copied) link = copiedLink.await()
                    val link = link
                    outcome = when {
                        graph == null -> Outcome.Problem(getString(R.string.share_not_connected_title), getString(R.string.share_not_connected), connect = true)
                        pdf != null -> runCatching { uploadPdf(graph.api, pdf) }.fold(
                            onSuccess = { Outcome.Saved(it.entry, existing = !it.created) },
                            onFailure = { Outcome.Problem(getString(R.string.share_failed_title), it.message ?: getString(R.string.share_pdf_failed)) },
                        )
                        link == null -> Outcome.Problem(getString(R.string.share_no_link_title), getString(if (copied) R.string.share_no_link_clipboard else R.string.share_no_link_shared))
                        else -> runCatching { graph.library.save(link) }.fold(
                            onSuccess = { saved -> if (saved == null) Outcome.Kept(link).also { SyncWork.whenOnline(this@ShareActivity) } else Outcome.Saved(saved.entry, existing = !saved.created) },
                            onFailure = { Outcome.Problem(getString(R.string.share_failed_title), it.message ?: getString(R.string.share_link_failed)) },
                        )
                    }
                    // Dismiss on its own after a moment, unless the reader has touched the card. Timed
                    // by the activity, not the composition, so it is six seconds of wall time.
                    if (outcome is Outcome.Saved || outcome is Outcome.Kept) lifecycleScope.launch { delay(6_000); if (!held) finish() }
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
                                Text(stringResource(R.string.share_brand), style = MaterialTheme.typography.titleMedium)
                            }
                            AnimatedContent(outcome, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "outcome") { current ->
                                when (current) {
                                    Outcome.Saving -> Status(null, stringResource(R.string.share_saving), if (pdf != null) stringResource(R.string.share_pdf_document) else link?.let { runCatching { java.net.URI(it).host }.getOrNull() })
                                    is Outcome.Saved -> if (locked) Status(Icons.Rounded.Check, stringResource(R.string.share_saved), null)
                                        else Saved(current.entry, current.existing, connection?.baseUrl.orEmpty())
                                    is Outcome.Kept -> Status(Icons.Rounded.CloudOff, stringResource(R.string.share_kept_title), stringResource(R.string.share_kept))
                                    is Outcome.Problem -> Status(if (current.connect) Icons.Rounded.LinkOff else Icons.Rounded.ErrorOutline, current.title, current.message, error = true)
                                }
                            }
                            (outcome as? Outcome.Kept)?.takeUnless { locked }?.let {
                                TagPicker(chosen, allTags, onChange = { chosen = it; held = true }, suggestionLimit = 6, modifier = Modifier.onFocusChanged { if (it.hasFocus) held = true })
                            }
                            (outcome as? Outcome.Saved)?.takeUnless { locked }?.let { saved ->
                                // Touching the tags keeps the card open.
                                TagPicker(
                                    chosen,
                                    allTags.filter { tag -> saved.entry.tags.none { Tags.same(it, tag.label) } },
                                    onChange = { chosen = it; held = true },
                                    suggestionLimit = 6,
                                    modifier = Modifier.onFocusChanged { if (it.hasFocus) held = true },
                                )
                                val shown = link
                                if (shown != null && pdf == null) {
                                    following?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                                        ?: androidx.compose.material3.TextButton(onClick = { follow(shown) }, enabled = !followBusy) {
                                            Icon(Icons.Rounded.RssFeed, null, Modifier.size(18.dp))
                                            Spacer(Modifier.width(8.dp))
                                            Text(stringResource(R.string.share_follow_site))
                                        }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                when (val current = outcome) {
                                    Outcome.Saving -> {}
                                    is Outcome.Saved -> {
                                        OutlinedButton(onClick = { finishWithTags(current.entry) }, enabled = !savingTags, modifier = Modifier.weight(1f)) { Text(stringResource(if (chosen.isEmpty()) R.string.action_done else R.string.share_save_tags)) }
                                        Button(onClick = { open(current.entry.id) }, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.share_read_now)) }
                                    }
                                    is Outcome.Kept -> OutlinedButton(
                                        // The tags go with the link when it is sent.
                                        onClick = { if (chosen.isEmpty() || graph == null) finish() else lifecycleScope.launch { runCatching { graph.library.save(current.url, chosen) }; finish() } },
                                        modifier = Modifier.weight(1f),
                                    ) { Text(stringResource(if (chosen.isEmpty()) R.string.action_done else R.string.share_save_tags)) }
                                    is Outcome.Problem -> {
                                        OutlinedButton(onClick = { finish() }, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.action_close)) }
                                        if (current.connect) Button(onClick = { open(null) }, modifier = Modifier.weight(1f)) { Text(stringResource(R.string.share_open_app)) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private suspend fun uploadPdf(api: com.vibewatch.wallaby.core.api.WallabyApi, uri: Uri): com.vibewatch.wallaby.core.api.SaveResult {
        val (name, bytes) = withContext(Dispatchers.IO) {
            val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            } ?: uri.lastPathSegment?.takeIf { it.endsWith(".pdf", ignoreCase = true) } ?: "document.pdf"
            val size = contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else null
            }
            if (size != null && size > MAX_PDF_BYTES) throw IllegalArgumentException(getString(R.string.share_pdf_too_large))
            val bytes = contentResolver.openInputStream(uri)?.use { readAtMost(it, MAX_PDF_BYTES + 1) } ?: throw IllegalArgumentException(getString(R.string.share_pdf_unreadable))
            if (bytes.size > MAX_PDF_BYTES) throw IllegalArgumentException(getString(R.string.share_pdf_too_large))
            name to bytes
        }
        return api.upload(name, bytes)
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
                Text(stringResource(if (existing) R.string.share_existing else R.string.share_saved), style = MaterialTheme.typography.titleMedium)
                Text(
                    stringResource(if (entry.extractionFailed) R.string.share_partly_read else R.string.share_ready),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (entry.extractionFailed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerHigh) {
            Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                val image = previewAddress(baseUrl, entry.previewImage, width = 160)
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
                            listOfNotNull(entry.domain?.removePrefix("www."), entry.lengthLabel).joinToString(" · "),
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

private const val MAX_PDF_BYTES = 50 * 1024 * 1024

/** Reads up to [limit] bytes, so an oversized file is noticed without loading all of it. */
private fun readAtMost(input: java.io.InputStream, limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(64 * 1024)
    while (out.size() < limit) {
        val read = input.read(buffer, 0, minOf(buffer.size, limit - out.size()))
        if (read < 0) break
        out.write(buffer, 0, read)
    }
    return out.toByteArray()
}
