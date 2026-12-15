package com.vibewatch.wallaby.core.studio

import com.vibewatch.wallaby.core.api.Briefing

/** What the phone tells the reader about today's briefing; [playable] when tapping it should start it. */
data class BriefingNotice(val title: String, val body: String, val playable: Boolean)

/**
 * The daily briefing's notification, made on the phone: once per briefing, only for today's, and
 * nothing for a day with nothing new (that is not news) or one still being made.
 */
object BriefingNotices {
    private val SETTLED = setOf("ready", "skipped", "failed")

    /** Whether [briefing] is today's ([today], `YYYY-MM-DD`) and won't change again: ready, skipped or failed. */
    fun settled(briefing: Briefing?, today: String): Boolean = briefing != null && briefing.date == today && briefing.status in SETTLED

    /**
     * Whether the hourly look for the briefing has nothing to ask the instance until tomorrow: [kept],
     * the briefing the phone keeps, is today's and settled, and it was handled ([handled] is the id
     * last announced, or settled without a notice) or the reader gets no notices ([notifying]).
     */
    fun nothingToAsk(kept: Briefing?, today: String, handled: String?, notifying: Boolean): Boolean =
        settled(kept, today) && (!notifying || kept!!.id == handled)

    /** [today] is the reader's local date, `YYYY-MM-DD`; [notified] the briefing last announced. */
    fun of(briefing: Briefing?, today: String, notified: String?): BriefingNotice? {
        if (briefing == null || briefing.date != today || briefing.id == notified) return null
        return when (briefing.status) {
            "ready" -> if (briefing.artifactId == null) null else BriefingNotice(
                "Your briefing is ready",
                listOfNotNull(
                    briefing.minutes.takeIf { it > 0 }?.let { "$it ${if (it == 1) "minute" else "minutes"}" },
                    briefing.entries.size.takeIf { it > 0 }?.let { "on ${if (it == 1) "one" else "$it"} of your recent saves" },
                ).joinToString(" ").replaceFirstChar { it.uppercase() }.ifEmpty { "Today’s audio overview of your saves." }.let { if (it.endsWith(".")) it else "$it." },
                playable = true,
            )
            "skipped" -> when (briefing.reason) {
                null, "no_new_articles" -> null
                "credits" -> BriefingNotice("No briefing today", "Your Studio credits ran out. They renew with your plan; see Plans on the web.", playable = false)
                "plan" -> BriefingNotice("No briefing today", "Daily briefings come with Wallaby Pro. See Plans on the web.", playable = false)
                "unavailable" -> BriefingNotice("No briefing today", "Studio isn’t set up on your Wallaby instance.", playable = false)
                else -> BriefingNotice("No briefing today", briefing.reason!!, playable = false)
            }
            "failed" -> BriefingNotice("Today’s briefing couldn’t be made", "No credits were used. Wallaby tries again tomorrow.", playable = false)
            else -> null
        }
    }
}
