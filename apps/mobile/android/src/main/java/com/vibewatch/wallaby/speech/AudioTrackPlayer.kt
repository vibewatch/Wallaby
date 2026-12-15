package com.vibewatch.wallaby.speech

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.PlaybackParams
import android.os.Build
import com.vibewatch.wallaby.core.speech.PcmPlayer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlin.math.max

/**
 * Streams float PCM to an [AudioTrack]. Speed changes the playback rate and keeps the pitch, so it
 * applies at once without speaking the paragraph again, as the web reader's playbackRate does.
 *
 * Kind to the battery: a few seconds are buffered, so with the screen off the player tops the
 * buffer up and looks at the position only a few times a second; it looks often (for the word
 * highlight) only while a screen follows the words, and not at all while paused. The track asks
 * for the power-saving output path, and one track plays paragraph after paragraph, skips included:
 * it is let go only when nothing is going to play ([idle]).
 */
class AudioTrackPlayer : PcmPlayer {
    /**
     * The track, and the [play] using it ([owner], null between paragraphs). A paragraph cut short
     * (skipped) leaves audio in it that must not play: whoever comes next drops it first.
     */
    private class Output(val audio: AudioTrack, val sampleRate: Int) {
        var owner: Any? = null
    }

    /** Guards [output]: the play loop runs on an IO thread, the controls on the main one. */
    private val lock = Any()
    private var output: Output? = null
    private val paused = MutableStateFlow(false)
    @Volatile private var speed = 1f
    @Volatile private var volume = 1f

    /** Tracks made so far; for tests. */
    @Volatile internal var tracksMade = 0
        private set

    override suspend fun play(samples: FloatArray, sampleRate: Int, following: () -> Boolean, onPosition: (Long) -> Unit) = withContext(Dispatchers.IO) {
        val owner = Any()
        val job = coroutineContext.job
        val audio = trackFor(sampleRate, owner)
        var finished = false
        // Runs under the lock, with the track still this play's.
        fun <T> on(block: AudioTrack.() -> T): T = using(audio, owner, job, block)
        try {
            // How long the buffer lasts at the fastest speed, less a margin: how long the player may sleep.
            val bufferMs = on { bufferSizeInFrames } * 1000L / sampleRate
            val topUpMs = (bufferMs / 4 / max(1f, speed)).toLong().coerceIn(FOLLOW_MS, UNFOLLOWED_MS)
            // Where this paragraph starts on the track, once it plays: the count goes on across paragraphs.
            var start = -1L
            var written = 0
            var last = -1L
            var stillSince = 0L
            // Silence added after this paragraph, or a paragraph given up on: dropped when it ends, so
            // the next one isn't heard late and its words not highlighted early.
            var leftover = false
            while (true) {
                ensureActive()
                if (paused.value) {
                    // Nothing plays while paused: wait to be resumed rather than looking.
                    paused.first { !it }
                    stillSince = 0L
                    continue
                }
                if (start < 0) start = on { if (playState != AudioTrack.PLAYSTATE_PLAYING) play(); head(this) }
                if (written < samples.size) {
                    val wrote = on { write(samples, written, samples.size - written, AudioTrack.WRITE_NON_BLOCKING) }
                    check(wrote >= 0) { "Audio output failed ($wrote)" }
                    written += wrote
                }
                val played = on { head(this) } - start
                if (played >= samples.size) break
                if (written >= samples.size && played == last) {
                    val now = System.nanoTime() / 1_000_000
                    if (stillSince == 0L) stillSince = now
                    else if (!leftover && played <= 0 && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                        // Before Android 12 a track starts only once its buffer is full, which a short
                        // paragraph (a heading) alone never fills: silence fills the rest, so it plays.
                        leftover = true
                        on { write(FloatArray(bufferSizeInFrames), 0, bufferSizeInFrames, AudioTrack.WRITE_NON_BLOCKING) }
                    }
                    // A track that doesn't move at all past the paragraph's due end is given up on.
                    else if (now - stillSince > STALL_MS + (samples.size - played) * 1000L / sampleRate) { leftover = true; break }
                } else stillSince = 0L
                last = played
                onPosition(played.coerceAtLeast(0) * 1000L / sampleRate)
                delay(if (following()) FOLLOW_MS else topUpMs)
            }
            // Played out: paused until the next paragraph, so an empty track isn't kept running
            // while that one is made.
            on { pause(); if (leftover) flush() }
            onPosition(samples.size * 1000L / sampleRate)
            finished = true
        } finally {
            // Played out, the track waits for the next paragraph. Cut short (stopped, skipped): what
            // is still buffered must not play, unless the next paragraph already took the track and
            // dropped it.
            withContext(NonCancellable) { letGo(owner, drop = !finished) }
        }
    }

    override fun pause() {
        paused.value = true
        synchronized(lock) { runCatching { output?.audio?.pause() } }
    }

    override fun resume() {
        paused.value = false
        synchronized(lock) { runCatching { output?.audio?.play() } }
    }

    override fun setSpeed(speed: Float) {
        this.speed = speed
        synchronized(lock) { output?.audio?.let(::applySpeed) }
    }

    override fun setVolume(volume: Float) {
        this.volume = volume
        synchronized(lock) { runCatching { output?.audio?.setVolume(volume) } }
    }

    override fun idle() = close()

    override fun release() = close()

    /** The track for [sampleRate], now [owner]'s: the one playing on, or a new one. */
    private fun trackFor(sampleRate: Int, owner: Any): AudioTrack = synchronized(lock) {
        output?.let {
            if (it.sampleRate == sampleRate) {
                // Taken from a paragraph cut short that hasn't let go yet: its audio is dropped first.
                if (it.owner != null) runCatching { it.audio.pause(); it.audio.flush() }
                it.owner = owner
                return it.audio
            }
        }
        close()
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
        val minimum = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        val audio = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(format)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_POWER_SAVING)
            // Before Android 12 a short paragraph is padded with silence up to the buffer's size, so
            // the buffer is kept to a second there, to keep the pause after it short.
            .setBufferSizeInBytes(max(minimum, sampleRate * Float.SIZE_BYTES * if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) BUFFER_SECONDS else 1))
            .build()
        // A paragraph starts once a tenth of a second is buffered, not the whole buffer, which a
        // heading alone would never fill.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) runCatching { audio.setStartThresholdInFrames(sampleRate / 10) }
        applySpeed(audio)
        audio.setVolume(volume)
        output = Output(audio, sampleRate).also { it.owner = owner }
        tracksMade++
        audio
    }

    /** [owner]'s paragraph is over: the track is free for the next, and with [drop] its audio is dropped. */
    private fun letGo(owner: Any, drop: Boolean) = synchronized(lock) {
        val current = output ?: return@synchronized
        if (current.owner !== owner) return@synchronized
        current.owner = null
        if (drop) runCatching { current.audio.pause(); current.audio.flush() }
    }

    /** Lets go of the track ([only] that one, when given), so the audio hardware can rest. */
    private fun close() = synchronized(lock) {
        val current = output ?: return@synchronized
        output = null
        runCatching { current.audio.pause(); current.audio.flush() }
        current.audio.release()
    }

    /**
     * Runs [block] on [audio] while it is still the track and [owner]'s. Taken by the next paragraph
     * (this one was skipped, so [job] is cancelled) the paragraph just ends; let go otherwise, it
     * fails, so reading stops visibly rather than hanging as if it played.
     */
    private fun <T> using(audio: AudioTrack, owner: Any, job: Job, block: AudioTrack.() -> T): T = synchronized(lock) {
        val current = output
        if (current?.audio !== audio || current.owner !== owner) {
            if (job.isCancelled) throw CancellationException("The paragraph was cut short")
            throw IllegalStateException("The audio output was let go")
        }
        audio.block()
    }

    private fun applySpeed(audio: AudioTrack) {
        runCatching { audio.playbackParams = PlaybackParams().setSpeed(speed).setPitch(1f) }
    }

    private fun head(audio: AudioTrack): Long = audio.playbackHeadPosition.toLong() and 0xffffffffL

    private companion object {
        const val BUFFER_SECONDS = 4
        /** Often enough for the word highlight to keep up with the voice. */
        const val FOLLOW_MS = 50L
        const val UNFOLLOWED_MS = 500L
        /** How long past its due end a paragraph that doesn't move is waited for. */
        const val STALL_MS = 1_000L
    }
}
