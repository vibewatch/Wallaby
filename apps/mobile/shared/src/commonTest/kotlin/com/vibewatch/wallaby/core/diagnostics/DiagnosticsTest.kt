package com.vibewatch.wallaby.core.diagnostics

import com.vibewatch.wallaby.core.api.WallabyException
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DiagnosticsTest {
    @BeforeTest @AfterTest fun reset() {
        Diagnostics.sink = null
        Diagnostics.clear()
    }

    @Test fun keepsTheLastLinesAndPassesEachToThePlatformLog() {
        val logged = mutableListOf<String>()
        Diagnostics.sink = { level, line -> logged += "$level $line" }
        repeat(250) { Diagnostics.info("tick", "n=$it") }
        val recent = Diagnostics.recent()
        assertEquals(200, recent.size)
        assertTrue(recent.first().endsWith("info tick n=50"))
        assertEquals("info tick n=249", logged.last())
    }

    @Test fun describesAFailureWithoutItsMessage() {
        val failure = WallabyException("Could not fetch https://example.com/private", 502, "fetch_failed", requestId = "abc123")
        Diagnostics.warn("sync.failed", failure, "saved link")
        val line = Diagnostics.recent().single()
        assertTrue(line.endsWith("warn sync.failed saved link HTTP 502 fetch_failed request=abc123"), line)
        assertFalse("example.com" in line)
    }

    @Test fun reportListsFactsSyncTheLastExitAndRecentLines() {
        Diagnostics.info("app.started")
        val report = Diagnostics.report(listOf("App" to "1.0 (1)"), listOf("Nothing waiting to be sent"), lastExit = null)
        assertTrue("App: 1.0 (1)" in report)
        assertTrue("  Nothing waiting to be sent" in report)
        assertTrue("Last abnormal exit: none recorded" in report)
        assertTrue(report.trimEnd().endsWith("info app.started"))
    }
}
