package com.vibewatch.wallaby.core.speech

import com.vibewatch.wallaby.core.api.WallabyException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okio.FileSystem

/**
 * The models the narrator speaks with, each loaded once and kept: the English voice the app ships
 * ([english]) and the Chinese voice, downloaded through [files] on first use, opened by [chinese]
 * from the model file's path, with each voice's style table added as it is first needed.
 */
class SpeechModels(
    private val files: SpeechModelFiles,
    private val fileSystem: FileSystem,
    private val english: suspend () -> SpeechModel,
    private val chinese: suspend (modelPath: String) -> KokoroSpeechModel,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val lock = Mutex()
    private var englishModel: SpeechModel? = null
    private var chineseModel: KokoroSpeechModel? = null

    /** The model for a plan, ready to speak with its voice. */
    @Throws(Exception::class)
    suspend fun load(choice: ModelChoice): SpeechModel = lock.withLock {
        when (choice.model) {
            VOICE_MODEL -> englishModel ?: english().also { englishModel = it }
            CHINESE_VOICE_MODEL -> {
                val download = choice.download ?: throw WallabyException("Your Wallaby instance did not say where to get the Chinese voice.")
                val model = chineseModel ?: chinese(files.get(download.model).toString()).also { chineseModel = it }
                if (!model.hasVoice(choice.voice.index)) {
                    val path = files.get(download.voice)
                    val bytes = withContext(io) { fileSystem.read(path) { readByteArray() } }
                    model.addVoice(choice.voice.index, Kokoro.styles(bytes))
                }
                model
            }
            else -> throw WallabyException("Your Wallaby instance uses a different voice model. Update the app to listen.")
        }
    }
}
