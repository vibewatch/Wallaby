package com.vibewatch.wallaby.app

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.core.content.edit
import com.vibewatch.wallaby.core.security.AppLock

/** The app lock's choices on this phone, and whether the phone can ask: it needs a screen lock. */
object AppLocks {
    /** A fingerprint or face, or the phone's PIN, pattern or password. */
    const val AUTHENTICATORS = BIOMETRIC_WEAK or DEVICE_CREDENTIAL

    private fun preferences(context: Context) = context.getSharedPreferences("app-lock", Context.MODE_PRIVATE)

    fun load(context: Context): AppLock = preferences(context).let { AppLock(System::currentTimeMillis, it.getBoolean("on", false), it.getInt("after", 0)) }

    fun save(context: Context, lock: AppLock) = preferences(context).edit {
        putBoolean("on", lock.enabled)
        putInt("after", lock.afterMinutes)
    }

    fun available(context: Context): Boolean = BiometricManager.from(context).canAuthenticate(AUTHENTICATORS) == BiometricManager.BIOMETRIC_SUCCESS
}
