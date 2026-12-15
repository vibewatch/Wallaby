package com.vibewatch.wallaby.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.vibewatch.wallaby.core.offline.Sealer
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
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
 * which would cost far more time and battery. Files sealed with the Keystore key itself, as
 * earlier versions did, are still read.
 */
class KeystoreSealer(directory: File) : Sealer {
    private val keyFile = File(directory, KEY_FILE)
    @Volatile private var dataKey: SecretKey? = null

    override fun seal(bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, dataKey()) }
        return MAGIC + cipher.iv + cipher.doFinal(bytes)
    }

    override fun open(bytes: ByteArray): ByteArray {
        if (bytes.size > MAGIC.size + IV_BYTES && MAGIC.indices.all { bytes[it] == MAGIC[it] }) {
            runCatching { decrypt(dataKey(), bytes, MAGIC.size) }.getOrNull()?.let { return it }
        }
        return decrypt(keystoreKey(), bytes, 0)
    }

    // One lock for every sealer, so two never make a data key each.
    private fun dataKey(): SecretKey = dataKey ?: synchronized(Companion) {
        dataKey ?: makeOrUnwrap()
    }

    private fun makeOrUnwrap(): SecretKey {
        val kept = keyFile.takeIf { it.isFile }?.let { file -> runCatching { decrypt(keystoreKey(), file.readBytes(), 0) }.getOrNull() }
        val raw = kept ?: ByteArray(32).also { fresh ->
            SecureRandom().nextBytes(fresh)
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, keystoreKey()) }
            val temporary = File(keyFile.parentFile, "$KEY_FILE.tmp")
            temporary.writeBytes(cipher.iv + cipher.doFinal(fresh))
            check(temporary.renameTo(keyFile)) { "The offline key could not be kept" }
        }
        return SecretKeySpec(raw, "AES").also { dataKey = it }
    }

    companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "wallaby-offline"
        private const val KEY_FILE = "offline-key"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        /** Marks a file sealed with the data key. */
        private val MAGIC = byteArrayOf(0x57, 0x53, 0x4b, 0x02)

        /** Seals [bytes] the way earlier versions did, with the Keystore key itself; for tests. */
        internal fun sealedTheOldWay(bytes: ByteArray): ByteArray {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, keystoreKey()) }
            return cipher.iv + cipher.doFinal(bytes)
        }

        /** Forgets the keys, so anything sealed with them can no longer be read. */
        fun forget(directory: File) = synchronized(Companion) {
            runCatching { keyStore().deleteEntry(KEY_ALIAS) }
            File(directory, KEY_FILE).delete()
        }

        private fun decrypt(key: SecretKey, bytes: ByteArray, offset: Int): ByteArray {
            val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, offset, IV_BYTES)) }
            return cipher.doFinal(bytes, offset + IV_BYTES, bytes.size - offset - IV_BYTES)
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
