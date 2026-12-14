package com.vibewatch.wallaby.core.api

import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertFailsWith
import kotlin.test.Test

class AddressesTest {
    @Test fun `normalizes an instance address and requires HTTPS`() {
        assertEquals("https://wallaby.example.com", instanceAddress(" wallaby.example.com/ "))
        assertEquals("https://read.example:8443/wallaby", instanceAddress("https://read.example:8443/wallaby/"))
        assertEquals("http://10.0.2.2:3000", instanceAddress("http://10.0.2.2:3000"))
        assertFailsWith<AddressException> { instanceAddress("http://wallaby.example.com") }
        assertFailsWith<AddressException> { instanceAddress("https://user:secret@wallaby.example.com") }
        assertFailsWith<AddressException> { instanceAddress("https://wallaby.example.com/?next=1") }
        assertFailsWith<AddressException> { instanceAddress("ftp://wallaby.example.com") }
    }

    @Test fun `finds the link in text another app shared`() {
        assertEquals("https://example.com/story?id=1", sharedLink("Worth reading: https://example.com/story?id=1."))
        assertEquals("http://example.com/a", sharedLink("(http://example.com/a)"))
        assertNull(sharedLink("No link here"))
        assertNull(sharedLink(null))
    }

    @Test fun `reads a connection link and rejects anything else`() {
        val link = "wallaby://connect?url=https%3A%2F%2Fwallaby.example.com&token=wby_abc%2B123"
        assertEquals(ConnectionLink("https://wallaby.example.com", "wby_abc+123"), connectionLink(link))
        assertNull(connectionLink("wallaby://connect?url=https%3A%2F%2Fwallaby.example.com"))
        assertNull(connectionLink("https://wallaby.example.com/connect?token=x"))
        assertFailsWith<AddressException> { connectionLink("wallaby://connect?url=http%3A%2F%2Fevil.example&token=x") }
    }
}
