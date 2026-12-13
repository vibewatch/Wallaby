package com.vibewatch.wallaby.data

import android.content.Context
import androidx.core.content.edit

/** How articles are set in the reader: chosen on the phone and kept on it. */
data class ReaderStyle(val fontSize: Int = 18, val serif: Boolean = true, val lineHeight: Float = 1.7f) {
    companion object {
        val sizes = 15..24
        val lineHeights = listOf(1.5f, 1.7f, 1.9f)
    }
}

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
