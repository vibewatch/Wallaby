package com.vibewatch.wallaby.core.security

/**
 * The optional app lock: when it is on, Wallaby asks for the phone's biometrics or screen lock on
 * starting, and on coming back after [afterMinutes] away (0: every time). The platforms do the
 * asking; this decides when.
 */
class AppLock(private val now: () -> Long, var enabled: Boolean = false, var afterMinutes: Int = 0) {
    /** Locked until the reader proves it's them: from the start when the lock is on. */
    var locked: Boolean = enabled
        private set

    private var leftAt: Long? = null

    /** The app went to the background. */
    fun left() {
        if (!locked) leftAt = now()
    }

    /** The app came back: locks when it was away long enough. Returns whether it is locked. */
    fun returned(): Boolean {
        val away = leftAt?.let { now() - it }
        if (enabled && away != null && away >= afterMinutes * 60_000L) locked = true
        leftAt = null
        return locked
    }

    fun unlocked() {
        locked = false
        leftAt = null
    }

    /** Turning the lock on doesn't lock straight away; turning it off unlocks. */
    fun set(on: Boolean, minutes: Int = afterMinutes) {
        enabled = on
        afterMinutes = minutes
        if (!on) locked = false
    }

    companion object {
        /** The choices offered for [afterMinutes]. */
        val choices = listOf(0, 1, 5, 15)

        fun label(minutes: Int): String = if (minutes == 0) "Immediately" else "After $minutes min"
    }
}
