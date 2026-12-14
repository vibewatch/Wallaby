package com.vibewatch.wallaby.core.security

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppLockTest {
    private var clock = 0L
    private val minute = 60_000L

    @Test fun locksOnStartAndAfterBeingAwayLongEnough() {
        val lock = AppLock({ clock }, enabled = true, afterMinutes = 5)
        assertTrue(lock.locked, "locked from the start")
        lock.unlocked()

        lock.left(); clock += 4 * minute
        assertFalse(lock.returned(), "back within five minutes")
        lock.left(); clock += 5 * minute
        assertTrue(lock.returned())
        // Still locked however often it comes and goes, until unlocked.
        lock.left(); clock += minute
        assertTrue(lock.returned())
        lock.unlocked()
        assertFalse(lock.locked)
    }

    @Test fun immediatelyMeansEveryTimeAndOffNeverLocks() {
        val lock = AppLock({ clock }, enabled = true, afterMinutes = 0)
        lock.unlocked()
        lock.left()
        assertTrue(lock.returned())

        lock.set(false)
        assertFalse(lock.locked, "turning it off unlocks")
        lock.left(); clock += 60 * minute
        assertFalse(lock.returned())
        assertFalse(AppLock({ clock }).locked)

        // Turned on while using the app: it locks next time, not now.
        lock.set(true, minutes = 1)
        assertFalse(lock.locked)
        assertFalse(lock.returned(), "came back without having left")
    }
}
