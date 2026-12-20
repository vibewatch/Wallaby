package com.vibewatch.wallaby.work

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.vibewatch.wallaby.MainActivity
import com.vibewatch.wallaby.R
import com.vibewatch.wallaby.app.wallaby
import com.vibewatch.wallaby.app.AppGraph
import com.vibewatch.wallaby.core.api.WallabyException
import com.vibewatch.wallaby.core.speech.NarrationVoice
import com.vibewatch.wallaby.core.studio.BriefingNotice
import com.vibewatch.wallaby.core.studio.BriefingNotices
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import java.util.concurrent.TimeUnit

/**
 * Background work: keeping articles and their voice offline, telling the reader their briefing is
 * ready, and bringing the Continue listening widget up to date with both.
 */
object BackgroundWork {
    private const val PREFETCH = "prefetch"
    private const val BRIEFING = "briefing"
    const val CHANNEL = "briefing"

    fun schedule(context: Context) {
        val work = WorkManager.getInstance(context)
        // Wi-Fi only, and while charging: a full article's voice plan can be a few megabytes, and
        // images and voices add up, so the regular top-up waits for the charger (usually overnight).
        // Save now in Settings still runs at once.
        val wifi = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresCharging(true).build()
        work.enqueueUniquePeriodicWork(PREFETCH, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<PrefetchWorker>(6, TimeUnit.HOURS).setConstraints(wifi).build())
        // The hourly look for today's briefing waits while the battery is low.
        val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build()
        work.enqueueUniquePeriodicWork(BRIEFING, ExistingPeriodicWorkPolicy.UPDATE, PeriodicWorkRequestBuilder<BriefingWorker>(1, TimeUnit.HOURS).setConstraints(online).build())
    }

    /** Saves for offline now, from Settings or after the queue changed. */
    fun prefetchNow(context: Context) {
        val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager.getInstance(context).enqueueUniqueWork("$PREFETCH-now", ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<PrefetchWorker>().setConstraints(online).build())
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelAllWork()
    }

    /** Whether to announce the daily briefing (on by default); the choice is this phone's. */
    fun notifyBriefing(context: Context): Boolean = context.getSharedPreferences("briefing", Context.MODE_PRIVATE).getBoolean("notify", true)

    fun setNotifyBriefing(context: Context, on: Boolean) {
        context.getSharedPreferences("briefing", Context.MODE_PRIVATE).edit { putBoolean("notify", on) }
    }
}

class PrefetchWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val graph = applicationContext.wallaby.graph ?: return Result.success()
        val work = graph.scope.async(Dispatchers.IO) { prefetch(graph) }
        return try { work.await() } finally { work.cancel() }
    }

    private suspend fun prefetch(graph: AppGraph): Result {
        if (!graph.offlineSettings.enabled) return Result.success()
        return try {
            graph.store.limitBytes = graph.offlineSettings.limitMb * 1024L * 1024L
            // The Chinese voice is 127 MB, and images add up: fetched ahead only on an unmetered network.
            val unmetered = applicationContext.getSystemService(android.net.ConnectivityManager::class.java)?.isActiveNetworkMetered == false
            graph.library.prefetch(NarrationVoice.preference(graph.listenSettings.voice), unread = graph.offlineSettings.unread, images = unmetered, prepareVoice = if (unmetered) graph::prepareVoice else null)
            withContext(Dispatchers.Main) { graph.widgetFeed.refresh() }
            Result.success()
        } catch (error: WallabyException) {
            if (error.unreachable) Result.retry() else Result.failure()
        }
    }
}

/**
 * Looks for today's briefing each hour and says once that it is ready, or why there is none, with a
 * notification made on the phone (no push service, so nothing leaves the instance).
 */
class BriefingWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val graph = applicationContext.wallaby.graph ?: return Result.success()
        val work = graph.scope.async(Dispatchers.IO) { briefing(graph) }
        return try { work.await() } finally { work.cancel() }
    }

    private suspend fun briefing(graph: AppGraph): Result {
        // Today's briefing is settled and was announced (or needn't be): nothing to ask the instance
        // until tomorrow, so the hourly check costs no network and no work.
        val seen = applicationContext.getSharedPreferences("briefing", Context.MODE_PRIVATE)
        val today = LocalDate.now().toString()
        if (BriefingNotices.nothingToAsk(graph.store.briefing(), today, seen.getString("notified", null), BackgroundWork.notifyBriefing(applicationContext))) return Result.success()
        // Kept offline for the Continue listening widget, which says how today's briefing is doing.
        val briefing = runCatching { graph.library.latestBriefing() }.getOrNull()
        withContext(Dispatchers.Main) { graph.widgetFeed.refresh() }
        if (briefing == null || !BackgroundWork.notifyBriefing(applicationContext)) return Result.success()
        val notice = BriefingNotices.of(briefing, today, seen.getString("notified", null))
        // Settled without a notice (nothing new today) counts as handled too, so the next checks rest.
        if (notice != null || BriefingNotices.settled(briefing, today)) seen.edit { putString("notified", briefing.id) }
        if (notice != null) notify(applicationContext, notice)
        return Result.success()
    }

    private fun notify(context: Context, notice: BriefingNotice) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            android.os.Build.VERSION.SDK_INT >= 33) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(BackgroundWork.CHANNEL, "Daily briefing", NotificationManager.IMPORTANCE_DEFAULT))
        // A ready briefing starts playing; a note about a missing one just opens the app.
        val open = PendingIntent.getActivity(context, 1, Intent(context, MainActivity::class.java).putExtra(MainActivity.EXTRA_BRIEFING, notice.playable), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(context, BackgroundWork.CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(notice.title)
            .setContentText(notice.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(notice.body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { NotificationManagerCompat.from(context).notify(BRIEFING_ID, notification) }
    }

    private companion object {
        const val BRIEFING_ID = 1
    }
}
