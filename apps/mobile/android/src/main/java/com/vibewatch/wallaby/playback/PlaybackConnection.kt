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
        if (controller != null) return
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        controller = MediaController.Builder(context.applicationContext, token).buildAsync()
    }

    fun release() {
        controller?.let(MediaController::releaseFuture)
        controller = null
    }
}
