package com.vibewatch.wallaby.ui

import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.Book
import com.vibewatch.wallaby.scan.TextScan
import kotlinx.coroutines.launch
import java.io.File

/**
 * Adds a passage from a paper book: photograph the page (or pick a photo) and the phone reads its
 * text, or type it; then name the book. Each book is one article in the library and each passage a
 * highlight on it, so book quotes come back in review and go to Obsidian with the rest.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PassageScreen(graph: AppGraph, onBack: () -> Unit, onAdded: (bookId: String) -> Unit, bottomInset: Dp = 0.dp) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var title by rememberSaveable { mutableStateOf("") }
    var author by rememberSaveable { mutableStateOf("") }
    var page by rememberSaveable { mutableStateOf("") }
    var passage by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    var photo by rememberSaveable { mutableStateOf<String?>(null) }
    var reading by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var books by remember { mutableStateOf<List<Book>>(emptyList()) }
    BackHandler(onBack = onBack)
    LaunchedEffect(graph) { books = runCatching { graph.api.books() }.getOrDefault(emptyList()) }

    fun read(uri: Uri, delete: Boolean) {
        reading = true
        error = null
        scope.launch {
            runCatching { TextScan.read(context, uri) }
                .onSuccess { text -> if (text.isBlank()) error = "No text was found in the photo." else passage = if (passage.isBlank()) text else "$passage\n\n$text" }
                .onFailure { error = it.message ?: "The photo could not be read." }
            if (delete) uri.path?.let { File(context.cacheDir, "scans/${File(it).name}").delete() }
            reading = false
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val uri = photo?.let(Uri::parse)
        if (taken && uri != null) read(uri, delete = true)
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) read(uri, delete = false) }
    fun takePhoto() {
        val file = File(context.cacheDir, "scans").apply { mkdirs() }.let { File(it, "page-${System.currentTimeMillis()}.jpg") }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.scans", file)
        photo = uri.toString()
        camera.launch(uri)
    }
    fun add() {
        adding = true
        error = null
        scope.launch {
            runCatching { graph.api.addPassage(title, author, passage, note, page.trim().toIntOrNull()) }
                .onSuccess {
                    val added = "Added to ${it.book.title}"
                    androidx.core.content.ContextCompat.getMainExecutor(context).execute { Toast.makeText(context, added, Toast.LENGTH_SHORT).show() }
                    onAdded(it.book.id)
                }
                .onFailure { error = it.message ?: "The passage could not be added." }
            adding = false
        }
    }

    Scaffold(
        modifier = Modifier.testTag("passage-screen"),
        topBar = {
            TopAppBar(
                title = { Text("Book passage") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") } },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 16.dp + bottomInset),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = ::takePhoto, enabled = !reading) {
                    Icon(Icons.Rounded.PhotoCamera, null)
                    Text("Photograph the page", Modifier.padding(start = 8.dp))
                }
                OutlinedButton(onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, enabled = !reading) {
                    Icon(Icons.Rounded.PhotoLibrary, "Choose a photo")
                }
            }
            OutlinedTextField(
                value = passage,
                onValueChange = { passage = it },
                label = { Text(if (reading) "Reading the photo…" else "Passage") },
                supportingText = { Text("Keep just the lines you want: the photo's whole page is read.") },
                minLines = 4,
                modifier = Modifier.fillMaxWidth().testTag("passage"),
            )
            OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Book") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("book-title"))
            // The books passages went to lately, to add to the same one again.
            val suggestions = books.filter { title.isBlank() || (it.title.contains(title.trim(), ignoreCase = true) && it.title != title) }.take(3)
            if (suggestions.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    suggestions.forEach { book -> AssistChip(onClick = { title = book.title; author = book.author }, label = { Text(book.title, maxLines = 1) }) }
                }
            }
            OutlinedTextField(value = author, onValueChange = { author = it }, label = { Text("Author") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(
                value = page,
                onValueChange = { value -> page = value.filter(Char::isDigit).take(6) },
                label = { Text("Page") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(value = note, onValueChange = { note = it }, label = { Text("Note") }, minLines = 2, modifier = Modifier.fillMaxWidth())
            error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Button(
                onClick = ::add,
                enabled = !adding && !reading && title.isNotBlank() && passage.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) { Text(if (adding) "Adding…" else "Add passage") }
        }
    }
}
