package com.vibewatch.wallaby.playback

import android.content.ComponentName
import android.content.Context
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture

/**
 * Connects the app to [PlaybackService] when listening starts, which lets Media3 keep the service
 * in the foreground with its notification while audio plays, screen on or off.
 */
object PlaybackConnection {
    private var controller: ListenableFuture<MediaController>? = null

    fun ensure(context: Context) {
        // Connecting, or connected: nothing to do. A service that stopped (disconnected, or the
        // connection refused) is started again with a new connection.
        controller?.let { pending -> if (!pending.isDone || runCatching { pending.get().isConnected }.getOrDefault(false)) return }
        controller?.let(MediaController::releaseFuture)
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        controller = MediaController.Builder(context.applicationContext, token).buildAsync()
    }
}
