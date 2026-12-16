package com.vibewatch.wallaby.core.api

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** Where signing in with an account got to: connected, or waiting for the second step's code. */
sealed class SignInStep {
    data class Connected(val connection: Connection) : SignInStep()

    /**
     * Two-step verification: send the code from the authenticator app (or a recovery code), or
     * the one emailed to [destination] (masked), with [challenge].
     */
    data class NeedsCode(val challenge: String, val method: String, val destination: String? = null) : SignInStep() {
        val byEmail: Boolean get() = method == "EMAIL"
    }
}

@Serializable
internal data class PasswordSignIn(val username: String, val password: String, val deviceName: String)

@Serializable
internal data class CodeSignIn(val challenge: String, val code: String, val deviceName: String)

@Serializable
internal data class IssuedToken(val token: String)

@Serializable
internal data class TwoFactorChallenge(val challenge: String, val method: String, val destination: String? = null)

/**
 * Signs in to the instance at [baseUrl] with a username (or email) and password, and the
 * two-step code when the account has one, for a personal API token named [deviceName]. The token
 * shows under Settings → API access on the web, where it can be revoked.
 */
class AccountSignIn(private val baseUrl: String, private val deviceName: String, private val transport: HttpTransport = KtorTransport()) {
    @Throws(Exception::class)
    suspend fun signIn(username: String, password: String): SignInStep {
        if (username.isBlank() || password.isEmpty()) throw WallabyException("Enter your username or email and your password.", 400, "invalid_request")
        return post(json.encodeToString(PasswordSignIn.serializer(), PasswordSignIn(username.trim(), password, deviceName)))
    }

    @Throws(Exception::class)
    suspend fun confirm(step: SignInStep.NeedsCode, code: String): SignInStep {
        if (code.isBlank()) throw WallabyException(if (step.byEmail) "Enter the code from the email." else "Enter the code from your authenticator app, or a recovery code.", 400, "invalid_request")
        return post(json.encodeToString(CodeSignIn.serializer(), CodeSignIn(step.challenge, code.trim().replace(" ", ""), deviceName)))
    }

    private suspend fun post(body: String): SignInStep {
        val response = try {
            transport.send("POST", "$baseUrl/api/tokens", mapOf("Accept" to "application/json", "Content-Type" to "application/json"), HttpBody.json(body))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            throw WallabyException("Could not reach your Wallaby instance. Check the address and your connection.", cause = error)
        }
        return when (response.status) {
            201 -> {
                val token = json.decodeFromString(IssuedToken.serializer(), response.body).token
                // Whose the token is, so the phone never hands one account's kept changes to another.
                val account = WallabyApi(Connection(baseUrl, token), transport).verify()
                SignInStep.Connected(Connection(baseUrl, token, account.id))
            }
            202 -> json.decodeFromString(TwoFactorChallenge.serializer(), response.body).let { SignInStep.NeedsCode(it.challenge, it.method, it.destination) }
            404 -> throw WallabyException("This instance doesn’t offer signing in from the app yet. Create an API token in its Settings instead.", 404, "not_found")
            else -> {
                val error = runCatching { json.decodeFromString(ApiErrorBody.serializer(), response.body).error }.getOrNull()
                throw WallabyException(error?.message?.takeIf { it.isNotBlank() } ?: "Your instance returned HTTP ${response.status}. Try again later.", response.status, error?.code)
            }
        }
    }
}
