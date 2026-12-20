package com.vibewatch.wallaby.app

import android.content.Context
import android.content.ContextWrapper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.LibraryView
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.data.LibraryOrders
import com.vibewatch.wallaby.ui.LibraryViewModel
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.guava.await
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccountGraphTest {
    @Test fun closingTheGraphJoinsViewModelLoadsBeforeItsStoreIsCleared() = runBlocking {
        withTimeout(10_000) {
            val target = InstrumentationRegistry.getInstrumentation().targetContext
            val directory = File(target.filesDir, "account-graph-test").apply { mkdirs() }
            val context = object : ContextWrapper(target) {
                override fun getApplicationContext(): Context = this
                override fun getFilesDir(): File = directory
            }
            val graph = withContext(Dispatchers.Main) { AppGraph(context, Connection("https://account-test.invalid", "old", "old")) {} }
            val requested = CompletableDeferred<Unit>()
            val answer = CompletableDeferred<Unit>()
            val api = WallabyApi(graph.connection) { _, url, _, _ ->
                if (!url.contains("view=reading")) {
                    requested.complete(Unit)
                    withContext(NonCancellable) { answer.await() }
                }
                HttpResponse(200, """{"items":[{"id":"old","url":"https://example.com/old"}],"page":1,"perPage":30,"total":1}""")
            }
            try {
                val model = withContext(Dispatchers.Main) {
                    LibraryViewModel(Library(api, graph.store), LibraryOrders(context), graph.scope)
                }
                requested.await()
                val closing = async(Dispatchers.Main) { graph.close() }
                withContext(Dispatchers.Main) { }
                assertFalse(closing.isCompleted)
                answer.complete(Unit)
                closing.await()
                graph.library.clear()
                graph.store.putPage("unread", listOf(Entry("new", "https://example.com/new")))
                withContext(Dispatchers.Main) { model.library.refresh() }
                assertEquals(listOf("new"), graph.library.keptPage(LibraryView.Unread)?.items?.map { it.id })
            } finally {
                answer.complete(Unit)
                withContext(NonCancellable + Dispatchers.Main) {
                    try {
                        api.onRejected = null
                        graph.close()
                    } finally {
                        directory.deleteRecursively()
                    }
                }
            }
        }
    }

    @Test fun anObsoleteTokenRejectionCannotDisconnectTheReplacementGraph() = runBlocking {
        withTimeout(10_000) {
            val app = InstrumentationRegistry.getInstrumentation().targetContext.wallaby
            try {
                withContext(Dispatchers.Main) { app.connect(Connection("https://account-test.invalid", "old", "old")) }
                val old = app.graphs.first { it?.connection?.account == "old" }!!
                val obsoleteRejection = old.api.onRejected!!
                withContext(Dispatchers.Main) { app.connect(Connection("https://account-test.invalid", "new", "new")) }
                val replacement = app.graphs.first { it?.connection?.account == "new" }!!
                withContext(Dispatchers.Main) { obsoleteRejection() }
                assertSame(replacement, app.graph)
                assertEquals("new", app.graph?.connection?.account)
                assertNull(app.rejected.value)
            } finally {
                withContext(NonCancellable + Dispatchers.Main) {
                    app.disconnect().join()
                    WorkManager.getInstance(app).cancelAllWork().result.await()
                    app.rejected.value = null
                }
            }
        }
    }
}
