package com.vibewatch.wallaby.playback

import android.net.Uri
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.vibewatch.wallaby.core.listen.ListenSession
import com.vibewatch.wallaby.core.listen.ListenState
import com.vibewatch.wallaby.core.listen.Track
import com.vibewatch.wallaby.core.speech.NarrationStatus

/**
 * The listening session as a Media3 player, so the notification, lock screen, headset buttons,
 * and Android Auto drive it. Paragraphs are the "previous" and "next" steps within a track; the
 * listen queue is the playlist after it. Audio is made on the phone a paragraph at a time and
 * played by the session, so there is no media to decode here.
 */
@OptIn(UnstableApi::class)
class SessionPlayer(looper: Looper, private val session: ListenSession, private val resolve: (MediaItem) -> Track?) : SimpleBasePlayer(looper) {
    private var listen: ListenState = session.state

    /**
     * Called on the main thread whenever the session changes. The media session (and with it the
     * notification, lock screen, car and watch) is told only when something it shows has changed:
     * not for each sentence read.
     */
    fun update(state: ListenState) {
        val before = listen
        listen = state
        if (shown(before) != shown(state)) invalidateState()
    }

    private fun shown(state: ListenState) = listOf(
        state.track, state.narration.status, state.narration.paragraph, state.narration.paragraphCount,
        state.narration.speed, state.queue, state.skipped,
    )

    override fun getState(): State {
        val narration = listen.narration
        val track = listen.track
        val commands = Player.Commands.Builder()
            .addAll(
                COMMAND_PLAY_PAUSE, COMMAND_STOP, COMMAND_GET_CURRENT_MEDIA_ITEM, COMMAND_GET_METADATA, COMMAND_GET_TIMELINE,
                COMMAND_SET_SPEED_AND_PITCH, COMMAND_SET_MEDIA_ITEM, COMMAND_CHANGE_MEDIA_ITEMS, COMMAND_PREPARE, COMMAND_RELEASE,
            )
            .apply {
                if (track != null) add(COMMAND_SEEK_TO_PREVIOUS).add(COMMAND_SEEK_TO_NEXT)
                if (listen.upNext != null) add(COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            }
            .build()
        val playbackState = when {
            track == null -> STATE_IDLE
            narration.status == NarrationStatus.Preparing -> STATE_BUFFERING
            narration.status == NarrationStatus.Finished -> STATE_ENDED
            narration.status == NarrationStatus.Idle || narration.status == NarrationStatus.Failed -> STATE_IDLE
            else -> STATE_READY
        }
        val playing = narration.status == NarrationStatus.Playing || narration.status == NarrationStatus.Preparing
        val playlist = buildList {
            track?.let { add(item(it, current = true)) }
            listen.queue.mapNotNull(Track::of).filter { it.key != track?.key && it.key !in listen.skipped }.forEach { add(item(it, current = false)) }
        }
        return State.Builder()
            .setAvailableCommands(commands)
            .setPlayWhenReady(playing && track != null, PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setPlaybackState(playbackState)
            .setPlaylist(playlist)
            .setCurrentMediaItemIndex(0)
            .setContentPositionMs(narration.paragraph * 1_000L)
            .setPlaybackParameters(PlaybackParameters(narration.speed))
            .build()
    }

    private fun item(track: Track, current: Boolean): MediaItemData {
        val narration = listen.narration
        val position = if (current && narration.paragraphCount > 0) "Paragraph ${narration.paragraph + 1} of ${narration.paragraphCount}" else null
        val metadata = MediaMetadata.Builder()
            .setTitle(track.title)
            .setArtist(listOfNotNull(track.subtitle.removePrefix("www.").takeIf { it.isNotBlank() }, position).joinToString(" · "))
            .setDisplayTitle(track.title)
            .setArtworkUri(track.imageUrl?.let(Uri::parse))
            .setIsPlayable(true)
            .setIsBrowsable(false)
            .setMediaType(if (track is Track.Overview) MediaMetadata.MEDIA_TYPE_PODCAST_EPISODE else MediaMetadata.MEDIA_TYPE_NEWS)
            .build()
        val mediaItem = MediaItem.Builder().setMediaId(track.key).setMediaMetadata(metadata).build()
        return MediaItemData.Builder(track.key).setMediaItem(mediaItem).setMediaMetadata(metadata).setDurationUs(C.TIME_UNSET).setIsSeekable(false).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
        val status = listen.narration.status
        when {
            playWhenReady && (status == NarrationStatus.Idle || status == NarrationStatus.Failed) && listen.track != null -> listen.track?.let { session.play(it, listen.narration.paragraph) }
            playWhenReady -> session.resume()
            else -> session.pause()
        }
        return Futures.immediateVoidFuture()
    }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
        when (seekCommand) {
            COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_FORWARD -> session.nextParagraph()
            COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_BACK, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> session.previousParagraph()
            COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> session.skipTrack()
            COMMAND_SEEK_TO_MEDIA_ITEM -> if (mediaItemIndex > 0) {
                listen.queue.mapNotNull(Track::of).filter { it.key != listen.track?.key }.getOrNull(mediaItemIndex - 1)?.let { session.play(it) }
            }
        }
        return Futures.immediateVoidFuture()
    }

    override fun handleSetMediaItems(mediaItems: List<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<*> {
        val chosen = mediaItems.getOrNull(startIndex.coerceAtLeast(0)) ?: mediaItems.firstOrNull()
        chosen?.let(resolve)?.let { session.play(it) }
        return Futures.immediateVoidFuture()
    }

    override fun handlePrepare(): ListenableFuture<*> = Futures.immediateVoidFuture()

    override fun handleStop(): ListenableFuture<*> {
        session.stop()
        return Futures.immediateVoidFuture()
    }

    override fun handleRelease(): ListenableFuture<*> = Futures.immediateVoidFuture()

    override fun handleSetPlaybackParameters(playbackParameters: PlaybackParameters): ListenableFuture<*> {
        session.narrator.setSpeed(playbackParameters.speed)
        return Futures.immediateVoidFuture()
    }
}
