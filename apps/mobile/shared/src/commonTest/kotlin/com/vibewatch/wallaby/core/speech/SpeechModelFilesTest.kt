package com.vibewatch.wallaby.core.speech

import kotlinx.coroutines.test.runTest
import okio.ByteString.Companion.toByteString
import okio.Path.Companion.toPath
import okio.fakefilesystem.FakeFileSystem
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SpeechModelFilesTest {
    private val bytes = ByteArray(300_000) { (it % 251).toByte() }
    private val file = ModelFile("/api/speech-models/m/voices/a.bin", bytes.toByteString().sha256().hex(), bytes.size.toLong())
    private val directory = "/models".toPath()

    /** Hands [content] over in chunks, as a download does; counts the calls. */
    private class Server(private val content: ByteArray) {
        var calls = 0
        val urls = mutableListOf<String>()
        suspend fun send(url: String, onBytes: suspend (ByteArray, Int) -> Unit) {
            calls++
            urls += url
            content.toList().chunked(65_536).forEach { chunk -> chunk.toByteArray().let { onBytes(it, it.size) } }
        }
    }

    @Test fun downloadsOnceAndKeepsTheFileUnderItsHash() = runTest {
        val fileSystem = FakeFileSystem()
        val server = Server(bytes)
        val files = SpeechModelFiles(fileSystem, directory, server::send)
        assertFalse(files.has(file))
        val path = files.get(file)
        assertEquals(directory / file.sha256, path)
        assertContentEquals(bytes, fileSystem.read(path) { readByteArray() })
        assertEquals(listOf("/api/speech-models/m/voices/a.bin"), server.urls)
        assertTrue(files.has(file))
        assertEquals(path, files.get(file))
        assertEquals(1, server.calls)
        // Nothing is left of the download's own directory.
        assertEquals(emptyList(), fileSystem.list(directory / ".partial"))
    }

    @Test fun refusesADamagedDownloadAndKeepsNothing() = runTest {
        val fileSystem = FakeFileSystem()
        val damaged = bytes.copyOf().also { it[1000] = 7 }
        val files = SpeechModelFiles(fileSystem, directory, Server(damaged)::send)
        assertFailsWith<SpeechModelException> { files.get(file) }
        assertFalse(fileSystem.exists(directory / file.sha256))
        val longer = SpeechModelFiles(fileSystem, directory, Server(bytes + bytes)::send)
        assertFailsWith<SpeechModelException> { longer.get(file) }
        assertFalse(files.has(file))
    }

    @Test fun loadsTheChineseModelOnceAndEachVoiceAsItIsNeeded() = runTest {
        val fileSystem = FakeFileSystem()
        val styles = ByteArray(Kokoro.STYLE_ROWS * Kokoro.STYLE_SIZE * 4)
        // Row 3 (a call of five tokens, pads included) starts with 1.0f.
        val at = 3 * Kokoro.STYLE_SIZE * 4
        styles[at + 2] = 0x80.toByte(); styles[at + 3] = 0x3f
        val voice = ModelFile("/api/speech-models/m/voices/zf_002.bin", styles.toByteString().sha256().hex(), styles.size.toLong())
        val modelBytes = ByteArray(1_000) { 1 }
        val network = ModelFile("/api/speech-models/m/model.onnx", modelBytes.toByteString().sha256().hex(), modelBytes.size.toLong())
        val contents = mapOf(voice.url to styles, network.url to modelBytes)
        val opened = mutableListOf<String>()
        val used = mutableListOf<FloatArray>()
        val files = SpeechModelFiles(fileSystem, directory) { url, onBytes -> contents.getValue(url).let { onBytes(it, it.size) } }
        val models = SpeechModels(files, fileSystem, english = { error("English is not asked for") }, chinese = { path ->
            opened += path
            KokoroSpeechModel { ids, style, _ -> used += style; Synthesis(FloatArray(ids.size), FloatArray(ids.size) { 1f }) }
        })
        val choice = ModelChoice(CHINESE_VOICE_MODEL, Voice("zf_002", 1), ModelDownload(network, voice))
        val model = models.load(choice)
        assertEquals(listOf((directory / network.sha256).toString()), opened)
        model.synthesize(longArrayOf(0, 1, 2, 3, 0), 1, 1f)
        assertEquals(1f, used.single()[0])
        assertEquals(Kokoro.STYLE_SIZE, used.single().size)
        assertEquals(model, models.load(choice))
        assertEquals(1, opened.size)
        assertFailsWith<IllegalStateException> { model.synthesize(longArrayOf(0, 1, 0), 0, 1f) }
    }
}
