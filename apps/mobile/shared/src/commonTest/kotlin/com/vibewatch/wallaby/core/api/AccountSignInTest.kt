package com.vibewatch.wallaby.core.api

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class AccountSignInTest {
    private val sent = mutableListOf<Pair<String, String>>()
    private fun signIn(vararg answers: HttpResponse): AccountSignIn {
        val queue = answers.toMutableList()
        return AccountSignIn("https://read.example.com", "Pixel 9 (Android app)") { _, url, headers, body ->
            // Once there is a token, it asks which account it is for.
            if (url == "https://read.example.com/api/me") {
                assertTrue(headers["Authorization"]?.startsWith("Bearer wby_") == true)
                return@AccountSignIn HttpResponse(200, """{"id":"u1","username":"reader"}""")
            }
            assertTrue(headers.keys.none { it.equals("Authorization", ignoreCase = true) }, "No token is sent before there is one")
            sent += url to body!!.bytes.decodeToString()
            queue.removeAt(0)
        }
    }

    @Test fun connectsWithAPasswordAlone() = runTest {
        val step = signIn(HttpResponse(201, """{"token":"wby_new"}""")).signIn(" reader ", "secret")
        assertEquals(SignInStep.Connected(Connection("https://read.example.com", "wby_new", account = "u1")), step)
        assertEquals("https://read.example.com/api/tokens", sent.single().first)
        assertEquals(Json.parseToJsonElement("""{"username":"reader","password":"secret","deviceName":"Pixel 9 (Android app)"}"""), Json.parseToJsonElement(sent.single().second))
    }

    @Test fun asksForTheSecondStepThenConnects() = runTest {
        val client = signIn(HttpResponse(202, """{"challenge":"c1","method":"EMAIL","destination":"r•••@example.com"}"""), HttpResponse(201, """{"token":"wby_two"}"""))
        val step = client.signIn("reader", "secret") as SignInStep.NeedsCode
        assertTrue(step.byEmail)
        assertEquals("r•••@example.com", step.destination)
        val connected = (client.confirm(step, "123 456") as SignInStep.Connected).connection
        assertEquals("wby_two", connected.token)
        assertEquals("https://read.example.com#u1", connected.owner)
        assertEquals(Json.parseToJsonElement("""{"challenge":"c1","code":"123456","deviceName":"Pixel 9 (Android app)"}"""), Json.parseToJsonElement(sent.last().second))
    }

    @Test fun passesOnTheInstancesReasonsAndExplainsAnOlderInstance() = runTest {
        val wrong = assertFailsWith<WallabyException> { signIn(HttpResponse(401, """{"error":{"code":"invalid_credentials","message":"The username or password is incorrect."}}""")).signIn("reader", "nope") }
        assertEquals("The username or password is incorrect.", wrong.message)
        assertEquals("invalid_credentials", wrong.code)
        assertEquals("rate_limited", assertFailsWith<WallabyException> { signIn(HttpResponse(429, """{"error":{"code":"rate_limited","message":"Too many sign-in attempts."}}""")).signIn("reader", "x") }.code)
        assertTrue(assertFailsWith<WallabyException> { signIn(HttpResponse(404, "<html>")).signIn("reader", "x") }.message!!.contains("API token"))
        assertEquals("invalid_request", assertFailsWith<WallabyException> { signIn().signIn(" ", "x") }.code)
    }
}
