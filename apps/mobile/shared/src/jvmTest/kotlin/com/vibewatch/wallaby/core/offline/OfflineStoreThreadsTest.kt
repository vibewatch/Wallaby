package com.vibewatch.wallaby.core.offline

import com.vibewatch.wallaby.core.api.Entry
import java.nio.file.Files
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import okio.FileSystem
import okio.Path.Companion.toOkioPath

/**
 * The store used from several threads at once, as on iOS, where coroutines resumed by the network
 * run on whichever thread answered: archiving several articles together writes the same kept list
 * and adds to the queue of changes from each of them.
 */
class OfflineStoreThreadsTest {
    private val directory = Files.createTempDirectory("offline-threads")

    @AfterTest fun removeDirectory() {
        FileSystem.SYSTEM.deleteRecursively(directory.toOkioPath())
    }

    @Test fun writesFromSeveralThreadsAtOnceAreAllKept() {
        val store = OfflineStore(FileSystem.SYSTEM, directory.toOkioPath(), Sealer.None) { System.currentTimeMillis() }
        val listed = (1..8).map { Entry(id = "e$it", url = "https://example.com/$it", title = "Title $it") }
        store.putPage("unread", listed)
        val threads = Executors.newFixedThreadPool(8)
        val failures = java.util.concurrent.ConcurrentLinkedQueue<Throwable>()
        repeat(8) { thread ->
            threads.execute {
                repeat(40) { round ->
                    runCatching {
                        val id = "t$thread-$round"
                        store.putEntry(Entry(id = id, url = "https://example.com/$id", title = id))
                        store.amendPages(listed[thread].id) { it.copy(archived = round % 2 == 0) }
                        store.addChange(Change.Update(id, archived = true))
                    }.onFailure { failures += it }
                }
            }
        }
        threads.shutdown()
        assertTrue(threads.awaitTermination(60, TimeUnit.SECONDS))
        assertTrue(failures.isEmpty(), "failures: ${failures.map { it.message }.distinct()}")
        assertEquals(8 * 40, store.changes().size, "every change is kept")
        assertEquals(8 * 40, store.entries().size, "every article is in the index")
    }
}
