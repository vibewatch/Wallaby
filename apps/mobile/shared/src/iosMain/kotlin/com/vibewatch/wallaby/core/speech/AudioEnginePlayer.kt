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
import kotlinx.coroutines.withContext
import platform.AVFAudio.AVAudioEngine
import platform.AVFAudio.AVAudioFormat
import platform.AVFAudio.AVAudioPCMBuffer
import platform.AVFAudio.AVAudioPlayerNode
import platform.AVFAudio.AVAudioPlayerNodeCompletionDataPlayedBack
import platform.AVFAudio.AVAudioUnitTimePitch
import platform.posix.memcpy

/**
 * Plays float PCM through AVAudioEngine, one paragraph per buffer. Speed goes through a time-pitch
 * unit, so it changes at once and keeps the voice's pitch, like the web reader's playbackRate. The
 * app sets up the audio session (playback, spoken audio) and reacts to interruptions.
 */
class AudioEnginePlayer : PcmPlayer {
    private val engine = AVAudioEngine()
    private val node = AVAudioPlayerNode()
    private val pitch = AVAudioUnitTimePitch()
    private var connectedRate = 0.0
    private var paused = false
    private var speed = 1f
    private var volume = 1f

    init {
        engine.attachNode(node)
        engine.attachNode(pitch)
    }

    override suspend fun play(samples: FloatArray, sampleRate: Int, onPosition: (Long) -> Unit) = withContext(Dispatchers.Main) {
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
            pitch.rate = speed
            node.volume = volume
            node.scheduleBuffer(buffer, completionCallbackType = AVAudioPlayerNodeCompletionDataPlayedBack) { _ -> done.complete(Unit) }
            if (!paused) node.play()
            while (!done.isCompleted) {
                ensureActive()
                onPosition(positionMs(sampleRate))
                delay(25)
            }
            onPosition(samples.size * 1000L / sampleRate)
        } finally {
            withContext(NonCancellable) { node.stop() }
        }
    }

    override fun pause() {
        paused = true
        node.pause()
    }

    override fun resume() {
        paused = false
        ensureRunning()
        node.play()
    }

    override fun setSpeed(speed: Float) {
        this.speed = speed
        pitch.rate = speed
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

    private fun positionMs(sampleRate: Int): Long {
        val rendered = node.lastRenderTime ?: return 0
        val time = node.playerTimeForNodeTime(rendered) ?: return 0
        return (time.sampleTime.coerceAtLeast(0) * 1000L) / sampleRate
    }
}
