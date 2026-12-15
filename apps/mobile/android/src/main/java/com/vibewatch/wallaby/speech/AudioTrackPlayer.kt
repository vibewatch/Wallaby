package com.vibewatch.wallaby.speech

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.PlaybackParams
import com.vibewatch.wallaby.core.speech.PcmPlayer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlin.math.max

/**
 * Streams float PCM to an [AudioTrack], one paragraph at a time. Speed changes the playback rate
 * and keeps the pitch, so it applies at once without speaking the paragraph again, as the web
 * reader's playbackRate does.
 *
 * Kind to the battery: a few seconds are buffered, so with the screen off the player tops the
 * buffer up and looks at the position only a few times a second; it looks often (for the word
 * highlight) only while a screen follows the words, and not at all while paused. The track asks
 * for the power-saving output path.
 */
class AudioTrackPlayer : PcmPlayer {
    @Volatile private var track: AudioTrack? = null
    private val paused = MutableStateFlow(false)
    @Volatile private var speed = 1f
    @Volatile private var volume = 1f

    override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) = withContext(Dispatchers.IO) {
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
        val minimum = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        val audio = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_POWER_SAVING)
            .setBufferSizeInBytes(max(minimum, sampleRate * Float.SIZE_BYTES * BUFFER_SECONDS))
            .build()
        track = audio
        try {
            applySpeed(audio)
            audio.setVolume(volume)
            if (!paused.value) audio.play()
            // How long the buffer lasts at the fastest speed, less a margin: how long the player may sleep.
            val bufferMs = audio.bufferSizeInFrames * 1000L / sampleRate
            val topUpMs = (bufferMs / 4 / max(1f, speed)).toLong().coerceIn(FOLLOW_MS, UNFOLLOWED_MS)
            var written = 0
            while (written < samples.size || audio.playbackHeadPosition.toLong() and 0xffffffffL < samples.size) {
                ensureActive()
                if (paused.value) {
                    // Nothing plays while paused: wait to be resumed rather than looking.
                    paused.first { !it }
                    continue
                }
                if (written < samples.size) {
                    val wrote = audio.write(samples, written, samples.size - written, AudioTrack.WRITE_NON_BLOCKING)
                    check(wrote >= 0) { "Audio output failed ($wrote)" }
                    written += wrote
                }
                onPosition(positionMs(audio, sampleRate))
                delay(if (following()) FOLLOW_MS else topUpMs)
            }
            onPosition(samples.size * 1000L / sampleRate)
        } finally {
            withContext(NonCancellable) {
                track = null
                runCatching { audio.pause(); audio.flush() }
                audio.release()
            }
        }
    }

    override fun pause() {
        paused.value = true
        runCatching { track?.pause() }
    }

    override fun resume() {
        paused.value = false
        runCatching { track?.play() }
    }

    override fun setSpeed(speed: Float) {
        this.speed = speed
        track?.let(::applySpeed)
    }

    override fun setVolume(volume: Float) {
        this.volume = volume
        runCatching { track?.setVolume(volume) }
    }

    override fun release() {
        runCatching { track?.pause() }
    }

    private fun applySpeed(audio: AudioTrack) {
        runCatching { audio.playbackParams = PlaybackParams().setSpeed(speed).setPitch(1f) }
    }

    private fun positionMs(audio: AudioTrack, sampleRate: Int): Long = (audio.playbackHeadPosition.toLong() and 0xffffffffL) * 1000L / sampleRate

    private companion object {
        const val BUFFER_SECONDS = 4
        /** Often enough for the word highlight to keep up with the voice. */
        const val FOLLOW_MS = 50L
        const val UNFOLLOWED_MS = 500L
    }
}
