package com.vibewatch.wallaby.speech

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.vibewatch.wallaby.core.speech.Kokoro
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/**
 * The downloaded Chinese model on the device's own ONNX Runtime. The app downloads it from the
 * instance; for this test push it first (it is skipped otherwise):
 * `adb push model_int8.onnx zf_001.bin /sdcard/Android/data/com.vibewatch.wallaby/files/kokoro/`.
 */
@RunWith(AndroidJUnit4::class)
class ChineseVoiceTest {
    @Test fun speaksChineseWithADurationForEachToken() = runBlocking<Unit> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = context.getExternalFilesDir("kokoro")
        val model = directory?.resolve("model_int8.onnx")
        val voice = directory?.resolve("zf_001.bin")
        assumeTrue("Push the Chinese model to run this test", model?.isFile == true && voice?.isFile == true)
        val started = System.nanoTime()
        val speech = VoiceModel.chinese(model!!.absolutePath).apply { addVoice(0, Kokoro.styles(voice!!.readBytes())) }
        val loadedMs = (System.nanoTime() - started) / 1_000_000
        // 你好，世界！ as the server plans it (ㄋㄧ2ㄏㄠ3, ㄕ十4ㄐㄝ4!).
        val ids = longArrayOf(0, 73, 127, 172, 88, 108, 169, 3, 16, 95, 144, 173, 89, 105, 173, 5, 0)
        val synthesisStarted = System.nanoTime()
        val result = speech.synthesize(ids, voice = 0, speed = 1f)
        val synthesisMs = (System.nanoTime() - synthesisStarted) / 1_000_000
        assertEquals(ids.size, result.durations.size)
        assertEquals(result.durations.sum().toInt() * 600, result.samples.size)
        assertTrue("expected audible speech", result.samples.maxOf { abs(it) } > 0.01f)
        android.util.Log.i("ChineseVoiceTest", "loaded in $loadedMs ms; ${result.samples.size / 24} ms of speech in $synthesisMs ms")
    }
}
