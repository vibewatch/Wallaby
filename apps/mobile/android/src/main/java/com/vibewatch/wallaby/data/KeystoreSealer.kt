package com.vibewatch.wallaby.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.vibewatch.wallaby.core.offline.Sealer
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Seals the offline copy of articles with AES-GCM, so a copy of the app's files does not reveal
 * what was saved. The files are sealed with a data key kept in [directory] wrapped by a key that
 * never leaves the Android Keystore, as the API token is: the Keystore (secure hardware, through
 * a system service) is asked once per process to unwrap it, not for every file read or written,
 * which would cost far more time and battery. A file that does not open (its key was forgotten)
 * is treated by the store as missing.
 */
class KeystoreSealer(directory: File) : Sealer {
    private val keyFile = File(directory, KEY_FILE)
    @Volatile private var dataKey: SecretKey? = null

    override fun seal(bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, dataKey()) }
        return cipher.iv + cipher.doFinal(bytes)
    }

    override fun open(bytes: ByteArray): ByteArray = decrypt(dataKey(), bytes)

    // One lock for every sealer, so two never make a data key each.
    private fun dataKey(): SecretKey = dataKey ?: synchronized(Companion) {
        dataKey ?: makeOrUnwrap()
    }

    private fun makeOrUnwrap(): SecretKey {
        val kept = keyFile.takeIf { it.isFile }?.let { unwrap(it.readBytes()) }
        val raw = kept ?: ByteArray(32).also { fresh ->
            SecureRandom().nextBytes(fresh)
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, keystoreKey()) }
            val temporary = File(keyFile.parentFile, "$KEY_FILE.tmp")
            temporary.writeBytes(cipher.iv + cipher.doFinal(fresh))
            check(temporary.renameTo(keyFile)) { "The offline key could not be kept" }
        }
        return SecretKeySpec(raw, "AES").also { dataKey = it }
    }

    /**
     * The data key in the key file, or null when it can never be read again: the Keystore key is
     * gone (cleared, or invalidated with the screen lock) or the file is damaged. Anything else (the
     * Keystore busy, say) throws, so a later call tries again rather than replacing the key, which
     * would make everything kept offline, unsent changes included, unreadable.
     */
    private fun unwrap(wrapped: ByteArray): ByteArray? {
        if (!keyStore().containsAlias(KEY_ALIAS)) return null
        return try {
            decrypt(keystoreKey(), wrapped)
        } catch (error: Exception) {
            if (generateSequence<Throwable>(error) { it.cause }.any { it is KeyPermanentlyInvalidatedException || it is UnrecoverableKeyException || it is AEADBadTagException } ||
                wrapped.size <= IV_BYTES) null
            else throw error
        }
    }

    companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "wallaby-offline"
        private const val KEY_FILE = "offline-key"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12

        /** Forgets the keys, so anything sealed with them can no longer be read. */
        fun forget(directory: File) = synchronized(Companion) {
            runCatching { keyStore().deleteEntry(KEY_ALIAS) }
            File(directory, KEY_FILE).delete()
        }

        private fun decrypt(key: SecretKey, bytes: ByteArray): ByteArray {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, IV_BYTES)) }
            return cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        }

        @Synchronized
        private fun keystoreKey(): SecretKey {
            (keyStore().getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
            val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
        }

        private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    }
}
