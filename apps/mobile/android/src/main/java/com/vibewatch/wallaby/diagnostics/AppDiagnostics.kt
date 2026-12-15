package com.vibewatch.wallaby.diagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.util.Log
import com.vibewatch.wallaby.core.diagnostics.Diagnostics
import com.vibewatch.wallaby.core.offline.Library
import java.time.Instant

/** Android's side of [Diagnostics]: Logcat, the last crash or abnormal exit, and the report "Copy diagnostics" makes. */
object AppDiagnostics {
    private const val TAG = "Wallaby"
    private const val PREFERENCES = "diagnostics"
    private const val CRASH = "last-crash"

    fun install(context: Context) {
        Diagnostics.sink = { level, line ->
            Log.println(when (level) { "error" -> Log.ERROR; "warn" -> Log.WARN; else -> Log.INFO }, TAG, line)
        }
        val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            // The exception's class and where it was thrown; its message can quote what was on screen.
            val frames = error.stackTrace.take(6).joinToString(" < ") { "${it.className.substringAfterLast('.')}.${it.methodName}:${it.lineNumber}" }
            preferences.edit().putString(CRASH, "${Instant.now()} ${error::class.java.name} at $frames on ${thread.name}").commit()
            previous?.uncaughtException(thread, error)
        }
        Diagnostics.info("app.started", "version=${version(context)} sdk=${Build.VERSION.SDK_INT}")
    }

    /** The last crash this app recorded, or else the system's newest record of an abnormal exit (Android 11 and later). */
    fun lastExit(context: Context): String? {
        val crash = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(CRASH, null)
        val system = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) systemExit(context) else null
        return listOfNotNull(crash, system).joinToString("; ").ifEmpty { null }
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private fun systemExit(context: Context): String? {
        val manager = context.getSystemService(ActivityManager::class.java) ?: return null
        val exit = manager.getHistoricalProcessExitReasons(context.packageName, 0, 10).firstOrNull { it.reason in abnormal } ?: return null
        val reason = when (exit.reason) {
            ApplicationExitInfo.REASON_CRASH -> "crash"
            ApplicationExitInfo.REASON_CRASH_NATIVE -> "native crash"
            ApplicationExitInfo.REASON_ANR -> "not responding"
            ApplicationExitInfo.REASON_LOW_MEMORY -> "low memory"
            ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive resource use"
            ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "failed to start"
            else -> "reason ${exit.reason}"
        }
        return "${Instant.ofEpochMilli(exit.timestamp)} system: $reason (${exit.processName})"
    }

    @get:androidx.annotation.RequiresApi(Build.VERSION_CODES.R)
    private val abnormal get() = setOf(
        ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_ANR,
        ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE, ApplicationExitInfo.REASON_INITIALIZATION_FAILURE,
    )

    private fun version(context: Context): String {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        return "${info.versionName} (${if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()})"
    }

    /** What "Copy diagnostics" puts on the clipboard: versions, sync, the last exit, recent log lines. No article text, no token. */
    suspend fun report(context: Context, library: Library): String = Diagnostics.report(
        facts = listOf(
            "App" to version(context),
            "System" to "Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}",
            "Instance version" to library.serverVersion(),
        ),
        sync = library.syncReport(),
        lastExit = lastExit(context),
    )
}
