package com.vibewatch.wallaby.work

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.vibewatch.wallaby.app.wallaby
import java.util.concurrent.TimeUnit

/** Sends what was saved or changed with no connection as soon as the phone is online again. */
object SyncWork {
    private const val NAME = "sync-when-online"

    fun whenOnline(context: Context) {
        val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(online)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.KEEP, request)
    }
}

class SyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val graph = applicationContext.wallaby.graph ?: return Result.success()
        // The network can be up before the instance is reachable: try again a little later.
        return if (runCatching { graph.library.sync() }.getOrDefault(false)) Result.success() else Result.retry()
    }
}
