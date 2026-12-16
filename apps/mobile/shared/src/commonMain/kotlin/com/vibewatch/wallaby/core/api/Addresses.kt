package com.vibewatch.wallaby.core.api

/** Thrown with a message that can be shown to the reader as is. */
class AddressException(message: String) : IllegalArgumentException(message)

/** Hosts allowed over plain HTTP: this device, and the development machine as the Android emulator sees it. */
private val developmentHosts = setOf("localhost", "127.0.0.1", "[::1]", "10.0.2.2")

private val addressPattern = Regex("""^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$""")
private val hostPattern = Regex("""^(\[[0-9A-Fa-f:.]+]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$""")
private val pathPattern = Regex("""^[A-Za-z0-9\-._~%!$&'()*+,;=:@/]*$""")

/**
 * Normalizes the address of a Wallaby instance. HTTPS is required; plain HTTP is accepted only for
 * local development. The result has no trailing slash.
 */
@Throws(AddressException::class)
fun instanceAddress(input: String): String {
    val text = input.trim().let { if ("://" in it) it else "https://$it" }
    val invalid = AddressException("Enter the full address of your Wallaby instance.")
    val match = addressPattern.matchEntire(text) ?: throw invalid
    val (rawScheme, authority, rawPath) = match.destructured
    val scheme = rawScheme.lowercase()
    if ('@' in authority) throw AddressException("Use an instance address without credentials, a query, or a fragment.")
    val host = hostPattern.matchEntire(authority) ?: throw invalid
    val hostname = host.groupValues[1].lowercase()
    val port = host.groupValues[2]
    if (hostname.isEmpty() || !pathPattern.matches(rawPath)) throw invalid
    if (scheme != "https" && !(scheme == "http" && hostname in developmentHosts)) {
        throw AddressException("Use HTTPS for your instance. HTTP is allowed only for local development.")
    }
    if (match.groups[4] != null || match.groups[5] != null) {
        throw AddressException("Use an instance address without credentials, a query, or a fragment.")
    }
    val portPart = if (port.isEmpty()) "" else ":${port.toInt()}"
    return "$scheme://$hostname$portPart${rawPath.trimEnd('/')}"
}

private val linkPattern = Regex("""https?://[^\s<>"'()\[\]]+""", RegexOption.IGNORE_CASE)

/** The first web link in text another app shared, without trailing punctuation. */
fun sharedLink(text: String?): String? =
    text?.let { linkPattern.find(it)?.value?.trimEnd('.', ',', ';', ':', '!', '?') }

/** The instance address and token in a connection link from Wallaby's settings. */
data class ConnectionLink(val address: String, val token: String)

/** Reads a connection link from Wallaby's settings: `wallaby://connect?url=…&token=…`. */
@Throws(AddressException::class)
fun connectionLink(link: String): ConnectionLink? {
    val prefix = "wallaby://connect?"
    if (!link.startsWith(prefix)) return null
    val parameters = link.removePrefix(prefix).substringBefore('#').split("&").mapNotNull { part ->
        val separator = part.indexOf('=')
        if (separator <= 0) null else part.substring(0, separator) to decodeQueryComponent(part.substring(separator + 1))
    }.toMap()
    val url = parameters["url"] ?: return null
    val token = parameters["token"]?.takeIf { it.isNotBlank() } ?: return null
    return ConnectionLink(instanceAddress(url), token)
}

/** Decodes `application/x-www-form-urlencoded` text: `+` is a space, `%XX` a UTF-8 byte. */
internal fun decodeQueryComponent(value: String): String {
    val bytes = ArrayList<Byte>(value.length)
    var index = 0
    while (index < value.length) {
        val char = value[index]
        when {
            char == '+' -> { bytes += ' '.code.toByte(); index++ }
            char == '%' && index + 2 < value.length -> {
                val hex = value.substring(index + 1, index + 3).toIntOrNull(16) ?: throw AddressException("The connection link is malformed.")
                bytes += hex.toByte()
                index += 3
            }
            char == '%' -> throw AddressException("The connection link is malformed.")
            else -> { char.toString().encodeToByteArray().forEach { bytes += it }; index++ }
        }
    }
    return bytes.toByteArray().decodeToString()
}

/** The host of an http(s) [address], lowercase and without brackets, or null. */
fun hostOf(address: String): String? =
    addressPattern.matchEntire(address)?.groupValues?.get(2)?.substringAfterLast('@')
        ?.let { hostPattern.matchEntire(it)?.groupValues?.get(1) }?.lowercase()?.removePrefix("[")?.removeSuffix("]")

/**
 * Whether [host] names this device or a private network by itself: an IP address that is loopback,
 * private, link-local, carrier-grade NAT or unspecified, or a name such as `localhost` or `*.local`.
 * An article's pictures from such hosts are not fetched (unless the instance itself is there), so an
 * article can't make the phone send requests to the devices around it. Names that only resolve to
 * such an address are checked where the phone resolves them.
 */
fun isPrivateHost(host: String): Boolean {
    val name = host.lowercase().removePrefix("[").removeSuffix("]").trimEnd('.')
    if (name == "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal") || name.endsWith(".home.arpa")) return true
    val v4 = name.split('.').takeIf { parts -> parts.size == 4 && parts.all { it.isNotEmpty() && it.length <= 3 && it.all(Char::isDigit) } }?.map { it.toInt() }
    if (v4 != null) return isPrivateIpv4(v4)
    if (':' !in name) return false
    // IPv6: loopback, unspecified, unique local (fc00::/7), link-local (fe80::/10), and IPv4-mapped.
    if (name == "::1" || name == "::") return true
    val first = name.substringBefore(':').ifEmpty { "0" }
    val head = first.toIntOrNull(16) ?: return false
    if (head and 0xfe00 == 0xfc00 || head and 0xffc0 == 0xfe80) return true
    val mapped = Regex("""^::ffff:(\d+\.\d+\.\d+\.\d+)$""").matchEntire(name)?.groupValues?.get(1)
    return mapped != null && isPrivateHost(mapped)
}

private fun isPrivateIpv4(octets: List<Int>): Boolean {
    val (a, b) = octets
    return a == 0 || a == 10 || a == 127 || (a == 169 && b == 254) || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 100 && b in 64..127)
}
