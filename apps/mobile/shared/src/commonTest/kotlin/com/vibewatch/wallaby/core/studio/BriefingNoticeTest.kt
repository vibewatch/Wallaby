package com.vibewatch.wallaby.core.studio

import com.vibewatch.wallaby.core.api.Briefing
import com.vibewatch.wallaby.core.api.BriefingEntry
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class BriefingNoticeTest {
    private val today = "2026-12-14"
    private fun briefing(status: String, reason: String? = null, date: String = today, minutes: Int = 9, entries: Int = 5) =
        Briefing("b1", date, status, reason, minutes, artifactId = if (status == "ready") "a1" else null, entries = (1..entries).map { BriefingEntry("e$it", "T$it") })

    @Test fun announcesTodaysReadyBriefingOnce() {
        assertEquals(BriefingNotice("Your briefing is ready", "9 minutes on 5 of your recent saves.", playable = true), BriefingNotices.of(briefing("ready"), today, notified = null))
        assertNull(BriefingNotices.of(briefing("ready"), today, notified = "b1"))
        assertNull(BriefingNotices.of(briefing("ready", date = "2026-12-13"), today, notified = null))
        assertEquals("1 minute on one of your recent saves.", BriefingNotices.of(briefing("ready", minutes = 1, entries = 1), today, null)?.body)
    }

    @Test fun explainsASkippedOrFailedBriefingButNotAQuietDay() {
        assertEquals("Your Studio credits ran out. They renew with your plan; see Plans on the web.", BriefingNotices.of(briefing("skipped", "credits"), today, null)?.body)
        assertEquals(false, BriefingNotices.of(briefing("skipped", "plan"), today, null)?.playable)
        assertEquals("The provider is down.", BriefingNotices.of(briefing("skipped", "The provider is down."), today, null)?.body)
        assertEquals("Today’s briefing couldn’t be made", BriefingNotices.of(briefing("failed", "timeout"), today, null)?.title)
        assertNull(BriefingNotices.of(briefing("skipped", "no_new_articles"), today, null))
        assertNull(BriefingNotices.of(briefing("running"), today, null))
    }

    @Test fun restsUntilTomorrowOnceTodaysBriefingIsSettledAndHandled() {
        // A quiet day (nothing new) is settled without a notice: handled once seen, then no more checks.
        assertTrue(BriefingNotices.settled(briefing("skipped", "no_new_articles"), today))
        assertTrue(BriefingNotices.nothingToAsk(briefing("skipped", "no_new_articles"), today, handled = "b1", notifying = true))
        assertTrue(BriefingNotices.nothingToAsk(briefing("ready"), today, handled = null, notifying = false))
        assertFalse(BriefingNotices.nothingToAsk(briefing("ready"), today, handled = null, notifying = true))
        assertFalse(BriefingNotices.nothingToAsk(briefing("running"), today, handled = "b1", notifying = true))
        assertFalse(BriefingNotices.nothingToAsk(briefing("ready", date = "2026-12-13"), today, handled = "b1", notifying = true))
        assertFalse(BriefingNotices.nothingToAsk(null, today, handled = null, notifying = false))
    }
}
