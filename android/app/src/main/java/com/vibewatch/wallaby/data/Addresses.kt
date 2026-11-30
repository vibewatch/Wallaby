package com.vibewatch.wallaby.data

import java.net.URI

/** Thrown with a message that can be shown to the reader as is. */
class AddressException(message: String) : IllegalArgumentException(message)

private val developmentHosts = setOf("localhost", "127.0.0.1", "[::1]", "::1", "10.0.2.2")

/**
 * Normalizes the address of a Wallaby instance. HTTPS is required; plain HTTP
 * is accepted only for local development (10.0.2.2 is the host machine as
 * seen from the Android emulator). The result has no trailing slash.
 */
fun instanceAddress(input: String): String {
    val text = input.trim().let { if ("://" in it) it else "https://$it" }
    val uri = try { URI(text) } catch (error: Exception) { throw AddressException("Enter the full address of your Wallaby instance.") }
    val scheme = uri.scheme?.lowercase()
    val host = uri.host?.lowercase() ?: throw AddressException("Enter the full address of your Wallaby instance.")
    if (scheme != "https" && !(scheme == "http" && host in developmentHosts)) {
        throw AddressException("Use HTTPS for your instance. HTTP is allowed only for local development.")
    }
    if (uri.userInfo != null || uri.query != null || uri.fragment != null) {
        throw AddressException("Use an instance address without credentials, a query, or a fragment.")
    }
    val port = if (uri.port == -1) "" else ":${uri.port}"
    val path = (uri.rawPath ?: "").trimEnd('/')
    return "$scheme://$host$port$path"
}

private val linkPattern = Regex("""https?://[^\s<>"'()\[\]]+""", RegexOption.IGNORE_CASE)

/** The first web link in text another app shared, without trailing punctuation. */
fun sharedLink(text: String?): String? =
    text?.let { linkPattern.find(it)?.value?.trimEnd('.', ',', ';', ':', '!', '?') }

/** A connection link from Wallaby's settings: wallaby://connect?url=…&token=… */
fun connectionLink(uri: URI): Pair<String, String>? {
    if (uri.scheme != "wallaby" || uri.host != "connect") return null
    val parameters = (uri.rawQuery ?: return null).split("&").mapNotNull { part ->
        val separator = part.indexOf('=')
        if (separator <= 0) null else part.substring(0, separator) to java.net.URLDecoder.decode(part.substring(separator + 1), "UTF-8")
    }.toMap()
    val url = parameters["url"] ?: return null
    val token = parameters["token"]?.takeIf { it.isNotBlank() } ?: return null
    return instanceAddress(url) to token
}
