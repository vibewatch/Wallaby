package com.vibewatch.wallaby.core.api

import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlin.test.Test

class AddressesTest {
    @Test fun normalizesAnInstanceAddressAndRequiresHTTPS() {
        assertEquals("https://wallaby.example.com", instanceAddress(" wallaby.example.com/ "))
        assertEquals("https://read.example:8443/wallaby", instanceAddress("https://read.example:8443/wallaby/"))
        assertEquals("http://10.0.2.2:3000", instanceAddress("http://10.0.2.2:3000"))
        assertFailsWith<AddressException> { instanceAddress("http://wallaby.example.com") }
        assertFailsWith<AddressException> { instanceAddress("https://user:secret@wallaby.example.com") }
        assertFailsWith<AddressException> { instanceAddress("https://wallaby.example.com/?next=1") }
        assertFailsWith<AddressException> { instanceAddress("ftp://wallaby.example.com") }
    }

    @Test fun findsTheLinkInTextAnotherAppShared() {
        assertEquals("https://example.com/story?id=1", sharedLink("Worth reading: https://example.com/story?id=1."))
        assertEquals("http://example.com/a", sharedLink("(http://example.com/a)"))
        assertNull(sharedLink("No link here"))
        assertNull(sharedLink(null))
    }

    @Test fun readsAConnectionLinkAndRejectsAnythingElse() {
        val link = "wallaby://connect?url=https%3A%2F%2Fwallaby.example.com&token=wby_abc%2B123"
        assertEquals(ConnectionLink("https://wallaby.example.com", "wby_abc+123"), connectionLink(link))
        assertNull(connectionLink("wallaby://connect?url=https%3A%2F%2Fwallaby.example.com"))
        assertNull(connectionLink("https://wallaby.example.com/connect?token=x"))
        assertFailsWith<AddressException> { connectionLink("wallaby://connect?url=http%3A%2F%2Fevil.example&token=x") }
    }

    @Test fun findsHostsOnThePhonesOwnNetwork() {
        assertEquals("cdn.example", hostOf("https://CDN.example:8443/a.jpg?x=1"))
        assertEquals("::1", hostOf("http://[::1]:80/x"))
        assertNull(hostOf("not a url"))
        for (host in listOf("localhost", "printer.local", "router.home.arpa", "db.internal", "127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.0.1"))
            assertTrue(isPrivateHost(host), host)
        for (host in listOf("example.com", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "localhost.example.com"))
            assertFalse(isPrivateHost(host), host)
    }
}
