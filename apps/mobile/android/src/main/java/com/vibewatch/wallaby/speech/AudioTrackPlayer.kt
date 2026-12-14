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
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.min

/**
 * Streams float PCM to an [AudioTrack], one paragraph at a time. Speed changes the playback rate
 * and keeps the pitch, so it applies at once without speaking the paragraph again, as the web
 * reader's playbackRate does.
 */
class AudioTrackPlayer : PcmPlayer {
    @Volatile private var track: AudioTrack? = null
    @Volatile private var paused = false
    @Volatile private var speed = 1f
    @Volatile private var volume = 1f

    override suspend fun play(samples: FloatArray, sampleRate: Int, onPosition: (Long) -> Unit) = withContext(Dispatchers.IO) {
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
        val minimum = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        val audio = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(max(minimum, sampleRate * 4 / 2))
            .build()
        track = audio
        try {
            applySpeed(audio)
            audio.setVolume(volume)
            if (!paused) audio.play()
            var written = 0
            while (written < samples.size) {
                ensureActive()
                val wrote = audio.write(samples, written, min(4_096, samples.size - written), AudioTrack.WRITE_NON_BLOCKING)
                check(wrote >= 0) { "Audio output failed ($wrote)" }
                written += wrote
                onPosition(positionMs(audio, sampleRate))
                if (wrote == 0) delay(20)
            }
            // The last buffer is still playing; follow it to the end.
            while (audio.playbackHeadPosition.toLong() and 0xffffffffL < samples.size) {
                ensureActive()
                onPosition(positionMs(audio, sampleRate))
                delay(25)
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
        paused = true
        runCatching { track?.pause() }
    }

    override fun resume() {
        paused = false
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
}
