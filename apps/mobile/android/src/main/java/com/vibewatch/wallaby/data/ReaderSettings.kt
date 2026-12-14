package com.vibewatch.wallaby.data

import android.content.Context
import androidx.core.content.edit
import com.vibewatch.wallaby.core.reader.ReaderStyle

class ReaderSettings(context: Context) {
    private val preferences = context.getSharedPreferences("reader", Context.MODE_PRIVATE)

    fun load() = ReaderStyle(
        fontSize = preferences.getInt("fontSize", 18).coerceIn(ReaderStyle.sizes),
        serif = preferences.getBoolean("serif", true),
        lineHeight = preferences.getFloat("lineHeight", 1.7f).takeIf { it in ReaderStyle.lineHeights } ?: 1.7f,
    )

    fun save(style: ReaderStyle) {
        preferences.edit { putInt("fontSize", style.fontSize).putBoolean("serif", style.serif).putFloat("lineHeight", style.lineHeight) }
    }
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
