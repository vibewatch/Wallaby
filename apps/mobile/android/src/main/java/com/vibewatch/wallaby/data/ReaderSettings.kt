package com.vibewatch.wallaby.data

import android.content.Context
import androidx.core.content.edit
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.reader.ReaderStyle
import com.vibewatch.wallaby.core.reader.ReaderTint

class ReaderSettings(context: Context) {
    private val preferences = context.getSharedPreferences("reader", Context.MODE_PRIVATE)

    fun load() = ReaderStyle(
        fontSize = preferences.getInt("fontSize", 18).coerceIn(ReaderStyle.sizes),
        serif = preferences.getBoolean("serif", true),
        lineHeight = preferences.getFloat("lineHeight", 1.7f).takeIf { it in ReaderStyle.lineHeights } ?: 1.7f,
        letterSpacing = preferences.getFloat("letterSpacing", 0f).takeIf { it in ReaderStyle.letterSpacings } ?: 0f,
        tint = ReaderTint.entries.firstOrNull { it.name == preferences.getString("tint", null) } ?: ReaderTint.None,
    )

    fun save(style: ReaderStyle) {
        preferences.edit {
            putInt("fontSize", style.fontSize).putBoolean("serif", style.serif).putFloat("lineHeight", style.lineHeight)
                .putFloat("letterSpacing", style.letterSpacing).putString("tint", style.tint.name)
        }
    }

    /** Archive an article once it is read to the end, as listening can (`autoArchiveListened`). */
    var archiveRead: Boolean
        get() = preferences.getBoolean("archiveRead", false)
        set(value) = preferences.edit { putBoolean("archiveRead", value) }
}

/** The natural voice and speed last chosen for listening, kept on the phone. */
class ListenSettings(context: Context) {
    private val preferences = context.getSharedPreferences("listen", Context.MODE_PRIVATE)

    val voice: String? get() = preferences.getString("voice", null)
    val speed: Float get() = preferences.getFloat("speed", 1f)

    fun save(voice: String, speed: Float) {
        preferences.edit { putString("voice", voice).putFloat("speed", speed) }
    }
}

/** Offline reading settings, kept on the phone. */
class OfflineSettings(context: Context) {
    private val preferences = context.getSharedPreferences("offline", Context.MODE_PRIVATE)

    var enabled: Boolean
        get() = preferences.getBoolean("enabled", true)
        set(value) = preferences.edit { putBoolean("enabled", value) }

    /** The most the offline copy may take, in megabytes. */
    var limitMb: Int
        get() = preferences.getInt("limitMb", (OfflineStore.DEFAULT_LIMIT / 1024 / 1024).toInt())
        set(value) = preferences.edit { putInt("limitMb", value) }

    /** How many of the newest unread articles to keep, after the listen queue. */
    var unread: Int
        get() = preferences.getInt("unread", 30)
        set(value) = preferences.edit { putInt("unread", value) }

    companion object {
        val limits = listOf(100, 250, 500, 1000, 2000)
    }
}

/** The order chosen for each library view, kept on the phone. */
class LibraryOrders(context: Context) {
    private val preferences = context.getSharedPreferences("library", Context.MODE_PRIVATE)

    fun get(view: com.vibewatch.wallaby.core.api.LibraryView): com.vibewatch.wallaby.core.api.LibraryOrder =
        com.vibewatch.wallaby.core.api.LibraryOrder.entries.firstOrNull { it.name == preferences.getString("order.${view.name}", null) } ?: com.vibewatch.wallaby.core.api.LibraryOrder.Newest

    fun set(view: com.vibewatch.wallaby.core.api.LibraryView, order: com.vibewatch.wallaby.core.api.LibraryOrder) {
        preferences.edit { putString("order.${view.name}", order.name) }
    }
}
