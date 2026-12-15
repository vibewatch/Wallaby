package com.vibewatch.wallaby.speech

import android.content.Context
import com.vibewatch.wallaby.core.speech.KokoroModel
import com.vibewatch.wallaby.core.speech.KokoroSpeechModel
import com.vibewatch.wallaby.core.speech.ParadeeModel
import com.vibewatch.wallaby.core.speech.SpeechModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The natural voice's models. English is bundled in the app (`assets/paradee/`, fetched at build
 * time) and loaded once per process: about half a second on a phone, then it stays warm across
 * articles. Chinese (Kokoro v1.1-zh, 127 MB) is downloaded on first use by the shared
 * [com.vibewatch.wallaby.core.speech.SpeechModels] and opened here from the checked file.
 */
object VoiceModel {
    private val lock = Mutex()
    private var model: ParadeeModel? = null

    suspend fun get(context: Context): SpeechModel = lock.withLock {
        model ?: withContext(Dispatchers.IO) {
            val bytes = context.applicationContext.assets.open("paradee/paradee_int8.onnx").use { it.readBytes() }
            ParadeeModel(bytes, threads = threads())
        }.also { model = it }
    }

    /** Opens the downloaded Chinese model; the shared code keeps it once open. */
    suspend fun chinese(path: String): KokoroSpeechModel = withContext(Dispatchers.IO) {
        KokoroModel(path, threads = threads(KOKORO_THREADS)).speech
    }

    /**
     * Two threads for the small English model: a paragraph only needs to be ready before the one
     * playing ends, which it manages easily, and fewer threads stay off the big, power-hungry
     * cores. The ten-times-larger Chinese model gets up to four, to keep ahead of the voice.
     */
    private fun threads(most: Int = 2) = Runtime.getRuntime().availableProcessors().coerceIn(1, most)

    private const val KOKORO_THREADS = 4
}
