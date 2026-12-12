package local.tagent.android.core

// Why each poll of the live connection ended, counted for the Battery section ("Battery" in docs/design/android-app.md). Every answer wakes the phone's
// radio, so the number of polls an hour is the cost of an idle connection; at a 300 s wait about 12 an hour are expected, and anything above that needs a
// reason. One poll has exactly one end, so the counts add up to the polls counted since the record began. They are kept as named extra counts of
// [PowerCounts] (`poll-end-<key>`), so the record gained no field. No android.* import: covered by PollEndTest.

/** How one poll ended. */
enum class PollEnd(val key: String) {
    /** An empty answer at the end of the wait it asked: the poll did what it should. */
    HELD("held"),

    /** An answer with at least one new notice (and no new event). */
    NOTICES("notices"),

    /** An answer with at least one new event this app knows (and no new notice). */
    EVENTS("events"),

    /** An answer with both. */
    BOTH("both"),

    /** An answer that had something in it but nothing the app uses: notices or events it already had or could not read, an event of a topic it does not know, or only a moved seq. */
    UNUSED("unused"),

    /** An empty answer, with nothing in it at all, that came back well before the wait asked: the engine, or something on the way, ended it early. */
    EARLY("early"),

    /** The engine had started again (`reset`). */
    RESET("reset"),

    /** The app ended it because the phone's network changed. */
    NETWORK("network"),

    /** No usable answer: an error, a refused connection, a read time-out, a proxy's page or a body that is not the engine's. */
    FAILED("failed"),
    ;

    /** The name of its count in [PowerCounts.extra]. */
    val countName: String get() = PollEnds.PREFIX + key
}

object PollEnds {
    const val PREFIX = "poll-end-"

    /** Early and empty polls that came back under [FAST_MS]: the engine (or a proxy) answered at once. */
    const val EARLY_FAST = "poll-end-early-fast"

    /** Starts of the live connection's worker (the service started, or started again after Android ended it): each begins with a poll at once. */
    const val SERVICE_STARTS = "poll-service-starts"
    const val FAST_MS = 5_000L

    /** How a poll with an answer of the engine ended; [saved] is the seq the app had saved when it asked, [asked] the wait it asked in seconds. */
    fun of(saved: Long?, answer: PollAnswer, asked: Int, elapsedMs: Long): PollEnd = when (answer) {
        is PollAnswer.Reset -> PollEnd.RESET
        PollAnswer.Invalid -> PollEnd.FAILED
        is PollAnswer.Notices -> {
            val notices = NoticeSeq.fresh(saved, answer.notices).isNotEmpty()
            val events = EngineEvents.fresh(saved, answer.events).isNotEmpty()
            when {
                notices && events -> PollEnd.BOTH
                notices -> PollEnd.NOTICES
                events -> PollEnd.EVENTS
                answer.notices.isNotEmpty() || answer.events.isNotEmpty() || answer.skipped > 0 || (saved != null && answer.seq > saved) -> PollEnd.UNUSED
                elapsedMs / 1000L >= asked - PollWait.EARLY_S -> PollEnd.HELD
                else -> PollEnd.EARLY
            }
        }
    }
}
