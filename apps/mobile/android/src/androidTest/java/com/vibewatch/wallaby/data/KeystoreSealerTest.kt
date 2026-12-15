package com.vibewatch.wallaby.data

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class KeystoreSealerTest {
    private val directory = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "sealer-test").apply { deleteRecursively(); mkdirs() }

    @Test fun sealsWithAKeptDataKeyAndStillReadsFilesSealedTheOldWay() {
        val text = "An article kept offline".encodeToByteArray()
        val old = KeystoreSealer.sealedTheOldWay(text)
        val sealer = KeystoreSealer(directory)
        val sealed = sealer.seal(text)
        assertFalse(sealed.toList().windowed(text.size).any { it == text.toList() })
        assertArrayEquals(text, sealer.open(sealed))
        assertArrayEquals(text, sealer.open(old))
        // Another process (a new sealer) unwraps the same data key.
        assertArrayEquals(text, KeystoreSealer(directory).open(sealed))
        assertTrue(File(directory, "offline-key").isFile)
        // Without its data key (the Keystore key itself is the app's, so it is left alone here), nothing opens.
        File(directory, "offline-key").delete()
        assertTrue(runCatching { KeystoreSealer(directory).open(sealed) }.isFailure)
    }
}
