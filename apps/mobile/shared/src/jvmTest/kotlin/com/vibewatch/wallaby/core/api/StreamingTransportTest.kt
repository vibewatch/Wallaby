package com.vibewatch.wallaby.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.HttpTimeout
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.utils.io.ByteChannel
import io.ktor.utils.io.writeStringUtf8
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/** The real transport reading an answer that arrives in pieces, split anywhere. */
class StreamingTransportTest {
    /** Writes [pieces] to the response one at a time, from [scope], as a server flushing as it goes. */
    private fun api(scope: CoroutineScope, vararg pieces: String) = WallabyApi(
        Connection("https://wallaby.example.com", "wby_token"),
        KtorTransport(
            HttpClient(MockEngine { _ ->
                val channel = ByteChannel()
                scope.launch {
                    for (piece in pieces) {
                        channel.writeStringUtf8(piece)
                        channel.flush()
                        delay(5)
                    }
                    channel.flushAndClose()
                }
                respond(channel, HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/x-ndjson"))
            }) { install(HttpTimeout) },
        ),
    )

    @Test fun joinsLinesSplitAcrossChunks() = runTest {
        val pieces = mutableListOf<String>()
        val (thread, message) = api(
            backgroundScope,
            """{"type":"delta","te""",
            """xt":"Tides "}""" + "\n" + """{"type":"delta","text":"follow the Mo""",
            """on [1]."}""" + "\n\n" + """{"type":"done","threadId":"t1","message":{"id":"m1","role":"assistant","content":"Tides follow the Moon [1].",""",
            """"sources":[{"n":1,"entryId":"e1","title":"Tides","paragraph":3}],"createdAt":"2026-12-14T08:00:00.000Z"}}""" + "\n",
        ).ask(AskTarget.Library(), "Why tides?") { pieces += it }
        assertEquals(listOf("Tides ", "follow the Moon [1]."), pieces)
        assertEquals("t1", thread)
        assertEquals(3, message.sources.single().paragraph)
    }

    @Test fun reportsAnErrorThatArrivesPartWay() = runTest {
        val pieces = mutableListOf<String>()
        val failure = assertFailsWith<WallabyException> {
            api(
                backgroundScope,
                """{"type":"delta","text":"Tides "}""" + "\n",
                """{"type":"error","message":"The provider stopped answering."}""" + "\n",
            ).ask(AskTarget.Article("e1"), "Why tides?") { pieces += it }
        }
        assertEquals(listOf("Tides "), pieces)
        assertEquals("The provider stopped answering.", failure.message)
    }

    @Test fun saysWhenTheAnswerIsCutOff() = runTest {
        val failure = assertFailsWith<WallabyException> { api(backgroundScope, """{"type":"delta","text":"Tides "}""" + "\n", """{"type":"del""").ask(AskTarget.Article("e1"), "Why?") }
        assertEquals("The answer was cut off. Try again.", failure.message)
    }
}
