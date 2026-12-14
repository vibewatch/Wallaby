package com.vibewatch.wallaby.core.speech

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okio.FileSystem
import okio.HashingSink
import okio.Path
import okio.buffer
import okio.use
import kotlin.random.Random

/**
 * The speech model files a device downloads on first use (the Chinese voice; English ships in the
 * app). Each file comes from the instance (`download`, usually [com.vibewatch.wallaby.core.api.WallabyApi.download]),
 * into its own empty directory, while its SHA-256 is computed; it is kept only when the hash and
 * size match the plan's, under a name that is its hash, so a kept file never needs checking again.
 */
class SpeechModelFiles(
    private val fileSystem: FileSystem,
    private val directory: Path,
    private val download: suspend (url: String, onBytes: suspend (ByteArray, Int) -> Unit) -> Unit,
) {
    private val lock = Mutex()

    private val progressFlow = MutableStateFlow<Pair<Long, Long>?>(null)

    /** Bytes received of the file being fetched, and its size; null when nothing is downloading. */
    val downloads: StateFlow<Pair<Long, Long>?> get() = progressFlow
    val progress: Pair<Long, Long>? get() = progressFlow.value

    /** Whether [file] is already here. */
    fun has(file: ModelFile): Boolean = pathOf(file)?.let { fileSystem.exists(it) } == true

    /** The local copy of [file], downloaded and checked first when needed. */
    @Throws(Exception::class)
    suspend fun get(file: ModelFile): Path = lock.withLock {
        val target = pathOf(file) ?: throw IllegalArgumentException("A model file's SHA-256 is 64 hex digits")
        if (fileSystem.exists(target) && fileSystem.metadata(target).size == file.bytes) return@withLock target
        val scratch = directory / ".partial" / Random.nextLong().toULong().toString(16)
        fileSystem.createDirectories(scratch)
        try {
            val partial = scratch / "download"
            val hashing = HashingSink.sha256(fileSystem.sink(partial))
            var received = 0L
            progressFlow.value = 0L to file.bytes
            hashing.buffer().use { out ->
                download(file.url) { bytes, count ->
                    received += count
                    if (received > file.bytes) throw SpeechModelException("The voice download is larger than expected.")
                    out.write(bytes, 0, count)
                    progressFlow.value = received to file.bytes
                }
            }
            if (received != file.bytes || hashing.hash.hex() != file.sha256.lowercase()) {
                throw SpeechModelException("The voice download was damaged; try again.")
            }
            fileSystem.createDirectories(directory)
            fileSystem.atomicMove(partial, target)
            target
        } finally {
            progressFlow.value = null
            fileSystem.deleteRecursively(scratch)
        }
    }

    /** Removes downloaded models, for disconnecting or freeing space. */
    fun clear() {
        fileSystem.deleteRecursively(directory)
    }

    private fun pathOf(file: ModelFile): Path? =
        file.sha256.lowercase().takeIf { SHA256.matches(it) }?.let { directory / it }

    private companion object {
        val SHA256 = Regex("[0-9a-f]{64}")
    }
}

class SpeechModelException(message: String) : Exception(message)
