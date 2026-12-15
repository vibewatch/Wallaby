@file:OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)

package com.vibewatch.wallaby.core.speech

import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.get
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import platform.AVFAudio.AVAudioEngine
import platform.AVFAudio.AVAudioFormat
import platform.AVFAudio.AVAudioPCMBuffer
import platform.AVFAudio.AVAudioPlayerNode
import platform.AVFAudio.AVAudioPlayerNodeCompletionDataPlayedBack
import platform.AVFAudio.AVAudioUnitTimePitch
import platform.posix.memcpy

/**
 * Plays float PCM through AVAudioEngine, one paragraph per buffer. Speed goes through a time-pitch
 * unit, so it changes at once and keeps the voice's pitch, like the web reader's playbackRate; at
 * normal speed the unit is bypassed, so its processing doesn't run on every sample. The
 * app sets up the audio session (playback, spoken audio) and reacts to interruptions. The engine
 * is paused with the voice and stopped when nothing is going to play, so the audio hardware rests
 * and the app can be suspended.
 */
class AudioEnginePlayer : PcmPlayer {
    private val engine = AVAudioEngine()
    private val node = AVAudioPlayerNode()
    private val pitch = AVAudioUnitTimePitch()
    private var connectedRate = 0.0
    private val paused = MutableStateFlow(false)
    private var speed = 1f
    private var volume = 1f

    init {
        engine.attachNode(node)
        engine.attachNode(pitch)
    }

    override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) = withContext(Dispatchers.Main) {
        val format = AVAudioFormat(standardFormatWithSampleRate = sampleRate.toDouble(), channels = 1u)
        if (connectedRate != sampleRate.toDouble()) {
            engine.stop()
            engine.connect(node, pitch, format)
            engine.connect(pitch, engine.mainMixerNode, format)
            connectedRate = sampleRate.toDouble()
        }
        val buffer = AVAudioPCMBuffer(pCMFormat = format, frameCapacity = samples.size.toUInt())
            ?: error("Audio output is not available")
        buffer.frameLength = samples.size.toUInt()
        val channel = buffer.floatChannelData?.get(0) ?: error("Audio output is not available")
        if (samples.isNotEmpty()) samples.usePinned { memcpy(channel, it.addressOf(0), (samples.size * Float.SIZE_BYTES).convert()) }

        val done = CompletableDeferred<Unit>()
        try {
            ensureRunning()
            node.stop()
            applySpeed()
            node.volume = volume
            node.scheduleBuffer(buffer, completionCallbackType = AVAudioPlayerNodeCompletionDataPlayedBack) { _ -> done.complete(Unit) }
            if (!paused.value) node.play()
            while (!done.isCompleted) {
                ensureActive()
                if (paused.value) {
                    // Nothing moves while paused: wait to be resumed rather than looking.
                    paused.first { !it }
                    continue
                }
                onPosition(positionMs(sampleRate))
                if (following()) delay(FOLLOW_MS) else withTimeoutOrNull(UNFOLLOWED_MS) { done.await() }
            }
            onPosition(samples.size * 1000L / sampleRate)
        } finally {
            withContext(NonCancellable) { node.stop() }
        }
    }

    override fun pause() {
        paused.value = true
        node.pause()
        engine.pause()
    }

    override fun resume() {
        paused.value = false
        ensureRunning()
        node.play()
    }

    override fun idle() {
        node.stop()
        engine.stop()
    }

    override fun setSpeed(speed: Float) {
        this.speed = speed
        applySpeed()
    }

    private fun applySpeed() {
        pitch.rate = speed
        pitch.bypass = speed == 1f
    }

    override fun setVolume(volume: Float) {
        this.volume = volume
        node.volume = volume
    }

    override fun release() {
        node.stop()
        engine.stop()
    }

    /** The engine stops when the route or configuration changes, such as headphones being unplugged. */
    private fun ensureRunning() {
        if (!engine.running && connectedRate > 0) engine.startAndReturnError(null)
    }

    private companion object {
        /** Often enough for the word highlight to keep up with the voice. */
        const val FOLLOW_MS = 50L
        /** With no screen showing the words, the sentence is all that's kept up to date. */
        const val UNFOLLOWED_MS = 1_000L
    }

    private fun positionMs(sampleRate: Int): Long {
        val rendered = node.lastRenderTime ?: return 0
        val time = node.playerTimeForNodeTime(rendered) ?: return 0
        return (time.sampleTime.coerceAtLeast(0) * 1000L) / sampleRate
    }
}
