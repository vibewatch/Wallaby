package com.vibewatch.wallaby.core.diagnostics

import com.vibewatch.wallaby.core.api.WallabyException
import kotlinx.atomicfu.locks.SynchronizedObject
import kotlinx.atomicfu.locks.synchronized
import kotlin.time.Clock

/**
 * What the app notes about itself: each line goes to the platform's log ([sink]) and the last
 * [KEPT] stay in memory for "Copy diagnostics". Lines name events, statuses and request ids,
 * never article text, links or the token.
 */
object Diagnostics {
    private const val KEPT = 200
    private val lock = SynchronizedObject()
    private val lines = ArrayDeque<String>()

    /** Where lines also go: Logcat on Android, the unified log on iOS. */
    var sink: ((level: String, line: String) -> Unit)? = null

    fun info(event: String, detail: String = "") = write("info", event, detail)

    fun warn(event: String, error: Throwable? = null, detail: String = "") = write("warn", event, join(detail, error))

    fun error(event: String, error: Throwable? = null, detail: String = "") = write("error", event, join(detail, error))

    /** The last lines, oldest first. */
    fun recent(): List<String> = synchronized(lock) { lines.toList() }

    /** A failure without its message, which can quote a link or the instance's words about an article. */
    fun describe(error: Throwable): String = when (error) {
        is WallabyException -> buildString {
            append(if (error.unreachable) "unreachable" else "HTTP ${error.status}")
            error.code?.let { append(" ").append(it) }
            error.requestId?.let { append(" request=").append(it) }
            error.cause?.let { append(" cause=").append(it::class.simpleName) }
        }
        else -> error::class.simpleName ?: "error"
    }

    /**
     * The text "Copy diagnostics" puts on the clipboard: [facts] about the app and device, then
     * [sync], the last abnormal exit, and the recent log lines.
     */
    fun report(facts: List<Pair<String, String>>, sync: List<String>, lastExit: String?): String = buildString {
        appendLine("Wallaby diagnostics, ${Clock.System.now()}")
        for ((name, value) in facts) appendLine("$name: $value")
        appendLine()
        appendLine("Sync")
        sync.forEach { appendLine("  $it") }
        appendLine()
        appendLine("Last abnormal exit: ${lastExit ?: "none recorded"}")
        appendLine()
        appendLine("Recent log")
        recent().forEach { appendLine("  $it") }
    }

    internal fun clear() = synchronized(lock) { lines.clear() }

    private fun write(level: String, event: String, detail: String) {
        val line = if (detail.isBlank()) event else "$event $detail"
        synchronized(lock) {
            lines.addLast("${Clock.System.now()} $level $line")
            while (lines.size > KEPT) lines.removeFirst()
        }
        runCatching { sink?.invoke(level, line) }
    }

    private fun join(detail: String, error: Throwable?): String =
        listOfNotNull(detail.ifBlank { null }, error?.let(::describe)).joinToString(" ")
}

/**
 * For long-lived scopes: a failure in work nobody waits for (writing the widget's state on a full
 * disk, say) is logged instead of ending the app.
 */
val loggingExceptions: kotlinx.coroutines.CoroutineExceptionHandler = kotlinx.coroutines.CoroutineExceptionHandler { _, error ->
    Diagnostics.error("coroutine.failed", error)
}
