package com.vibewatch.wallaby.speech

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.vibewatch.wallaby.core.speech.SpeechTiming
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.abs

/** The bundled model on the device's own ONNX Runtime: it loads from the APK and speaks. */
@RunWith(AndroidJUnit4::class)
class VoiceModelTest {
    @Test fun speaksWithDurationsOnTheDevice() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val started = System.nanoTime()
        val model = VoiceModel.get(context)
        val loadedMs = (System.nanoTime() - started) / 1_000_000
        // "Hello there." (həlˈO ðˈɛɹ.) as the server plans it: boundary tokens around the phonemes.
        val ids = longArrayOf(0, 50, 83, 54, 156, 31, 16, 81, 156, 86, 123, 4, 0)
        val synthesisStarted = System.nanoTime()
        val speech = model.synthesize(ids, voice = 0, speed = 1f)
        val synthesisMs = (System.nanoTime() - synthesisStarted) / 1_000_000
        assertEquals(ids.size, speech.durations.size)
        assertEquals(speech.durations.sumOf { SpeechTiming.roundHalfToEven(it.toDouble()) }.toInt() * 600, speech.samples.size)
        assertTrue("expected audible speech", speech.samples.maxOf { abs(it) } > 0.01f)
        android.util.Log.i("VoiceModelTest", "loaded in $loadedMs ms; ${speech.samples.size / 24} ms of speech in $synthesisMs ms")
        assertTrue(VoiceModel.get(context) === model)
    }
}
