package com.vibewatch.wallaby.core.listen

import com.vibewatch.wallaby.core.api.Artifact
import com.vibewatch.wallaby.core.api.Connection
import com.vibewatch.wallaby.core.api.Entry
import com.vibewatch.wallaby.core.api.HttpResponse
import com.vibewatch.wallaby.core.api.QueueItem
import com.vibewatch.wallaby.core.api.WallabyApi
import com.vibewatch.wallaby.core.offline.Library
import com.vibewatch.wallaby.core.offline.OfflineStore
import com.vibewatch.wallaby.core.offline.Sealer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okio.Path.Companion.toPath
import okio.fakefilesystem.FakeFileSystem
import kotlin.test.Test
import kotlin.test.assertEquals

class LibraryListenBackendTest {
    @Test fun finishesOnlyTheMatchingArticleOrOverviewAndHonorsExplicitQueueIds() = runTest {
        val article = QueueItem("article", entry = Entry("a", "https://example.com/a"))
        val overview = QueueItem("overview", artifact = Artifact("o", "audio_overview", "ready"))
        val duplicate = article.copy(id = "duplicate")
        val cases = listOf(
            Triple(listOf(overview, article), Track.Article("a", "A"), "article"),
            Triple(listOf(article, overview), Track.Overview("o", "O"), "overview"),
            Triple(listOf(article, duplicate, overview), Track.Article("a", "A", queueItemId = "duplicate"), "duplicate"),
            Triple(listOf(overview, article), Track.Article("a", "A", queueItemId = "local-a"), "article"),
            Triple(listOf(article, overview), Track.Article("missing", "Missing"), null),
        )
        for ((items, track, expected) in cases) {
            val queue = items.toMutableList()
            val deleted = mutableListOf<String>()
            val api = WallabyApi(Connection("https://w.example", "token")) { method, url, _, _ ->
                if (method == "DELETE") {
                    val id = url.substringAfterLast("/")
                    deleted += id
                    queue.removeAll { it.id == id }
                    HttpResponse(204, "")
                } else HttpResponse(200, """{"items":${Json.encodeToString(queue)}}""")
            }
            val store = OfflineStore(FakeFileSystem(), "/offline".toPath(), Sealer.None) { 0L }
            LibraryListenBackend(Library(api, store), backgroundScope) { null }.finished(track)
            assertEquals(listOfNotNull(expected), deleted)
        }
    }
}
