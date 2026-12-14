package com.vibewatch.wallaby.speech

import com.vibewatch.wallaby.core.speech.PcmPlayer
import com.vibewatch.wallaby.core.speech.ParadeeModel
import com.vibewatch.wallaby.core.speech.SpeechModel

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The natural voice's model, bundled in the app (`assets/paradee/`, fetched at build time) and
 * loaded once per process: about half a second on a phone, then it stays warm across articles.
 */
object VoiceModel {
    private val lock = Mutex()
    private var model: ParadeeModel? = null

    suspend fun get(context: Context): SpeechModel = lock.withLock {
        model ?: withContext(Dispatchers.IO) {
            val bytes = context.applicationContext.assets.open("paradee/paradee_int8.onnx").use { it.readBytes() }
            ParadeeModel(bytes, threads = Runtime.getRuntime().availableProcessors().coerceIn(1, 4))
        }.also { model = it }
    }
}
