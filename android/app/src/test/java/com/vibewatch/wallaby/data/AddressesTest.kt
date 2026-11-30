package com.vibewatch.wallaby.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.net.URI

class AddressesTest {
    @Test fun `normalizes an instance address and requires HTTPS`() {
        assertEquals("https://wallaby.example.com", instanceAddress(" wallaby.example.com/ "))
        assertEquals("https://read.example:8443/wallaby", instanceAddress("https://read.example:8443/wallaby/"))
        assertEquals("http://10.0.2.2:3000", instanceAddress("http://10.0.2.2:3000"))
        assertThrows(AddressException::class.java) { instanceAddress("http://wallaby.example.com") }
        assertThrows(AddressException::class.java) { instanceAddress("https://user:secret@wallaby.example.com") }
        assertThrows(AddressException::class.java) { instanceAddress("https://wallaby.example.com/?next=1") }
        assertThrows(AddressException::class.java) { instanceAddress("ftp://wallaby.example.com") }
    }

    @Test fun `finds the link in text another app shared`() {
        assertEquals("https://example.com/story?id=1", sharedLink("Worth reading: https://example.com/story?id=1."))
        assertEquals("http://example.com/a", sharedLink("(http://example.com/a)"))
        assertNull(sharedLink("No link here"))
        assertNull(sharedLink(null))
    }

    @Test fun `reads a connection link and rejects anything else`() {
        val link = URI("wallaby://connect?url=https%3A%2F%2Fwallaby.example.com&token=wby_abc%2B123")
        assertEquals("https://wallaby.example.com" to "wby_abc+123", connectionLink(link))
        assertNull(connectionLink(URI("wallaby://connect?url=https%3A%2F%2Fwallaby.example.com")))
        assertNull(connectionLink(URI("https://wallaby.example.com/connect?token=x")))
        assertThrows(AddressException::class.java) { connectionLink(URI("wallaby://connect?url=http%3A%2F%2Fevil.example&token=x")) }
    }
}
