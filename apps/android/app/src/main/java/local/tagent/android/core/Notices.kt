package local.tagent.android.core

// The pure rules of the app's notifications ("Notifications" in docs/design/android-app.md): what the engine's long poll answers (GET /api/android-notices),
// which channel a notice goes to, the id that keeps one notification per item, the back-off after a failure, what a tap opens, the order of the engine's
// addresses, and when the live connection runs. The Android side is NotificationService.kt and Notifier.kt. No android.* import: covered by NoticesTest.

/** One notice of the engine (services/android-notices.js): every field already cleaned and cut by the parser. */
data class Notice(
    val seq: Long,
    /** ISO 8601, as the engine wrote it; empty when it was missing. */
    val at: String,
    /** `item`, `direct` or `test`. */
    val kind: String,
    val title: String,
    val text: String,
    val from: String?,
    val status: String?,
    /** What one notification is kept under (the same key updates it): an item's key, null for a message. */
    val key: String?,
    /** A page path of the engine ('/...') or an http(s) address, or null. */
    val target: String?,
    /** A scheduled reminder that came due. */
    val scheduled: Boolean,
    /** `message` (a notification) or `call` (a strong alert that rings like an incoming call: [Calls]). A notice of an older engine has none: a message. */
    val mode: String = Notices.MODE_MESSAGE,
    /** `ask` (an item), `update` or `urgent` (a message of an agent), else null. A notice of an older engine has none of this and the next two. */
    val level: String? = null,
    /** No sound and no pop-up: the message is in T-Attention's Updates. */
    val quiet: Boolean = false,
    /** What an item asks of the person. */
    val ask: Ask? = null,
    /** For an item relayed from another engine, whose [key] names nothing here: the key the buttons act by. */
    val actKey: String? = null,
)

/** What one poll answered. */
sealed class PollAnswer {
    /**
     * The notices after what was asked (oldest first; may be none), the engine's latest seq, and the events after what was asked (an engine of v2.235
     * and later answers them to a poll with `events=1`; an older engine has none: [EngineEvents]).
     */
    data class Notices(
        val seq: Long,
        val notices: List<Notice>,
        val events: List<EngineEvent> = emptyList(),
        /** For a poll with `vpn=1`: whether the engine tests the nodes and how long ago it did ([EngineNodes.PollInfo]); null from an older engine. */
        val vpn: EngineNodes.PollInfo? = null,
        /** The person's language of the page (`lang`, "en" or "zh"); null while the person never chose, and from an older engine ([AppLanguages.decide]). */
        val language: AppLanguage? = null,
        /** How many entries of `notices` and `events` could not be read and were left out (the Battery section's "Poll ends": [PollEnds]). */
        val skipped: Int = 0,
    ) : PollAnswer()

    /** The engine started again: its seq is behind what the app saved. */
    data class Reset(val seq: Long) : PollAnswer()

    /** Not JSON, not an object, or without a seq. */
    object Invalid : PollAnswer() {
        override fun toString() = "Invalid"
    }
}

/** The channels of the app's notices; [id] is the Android channel id. */
enum class NoticeChannel(val id: String) {
    /** High importance: an item that needs the person, and a scheduled reminder. */
    NEEDS_YOU("needs_you"),

    /** Default importance: review, failed and the other item changes. */
    UPDATES("updates"),

    /** Default importance: a message of an agent, and the test. */
    MESSAGES("messages"),

    /**
     * High importance, no sound and no vibration of its own: a strong alert that rings like an incoming call (a notice of the mode `call`); the app
     * rings it itself (CallSound). `_v2`: the first "calls" channel rang by itself, and Android keeps a channel's sound once it exists
     * ([Calls.RETIRED_CHANNEL_ID]).
     */
    CALLS("calls_v2"),

    /** Low importance, so silent and without a pop-up: the quiet updates of agent sessions. */
    AGENT_UPDATES("agent_updates"),
}

/** The channel of the Bluetooth battery reminder: made when the reminder is turned on, so a phone that never uses it does not list it. */
const val BLUETOOTH_BATTERY_CHANNEL_ID = "bluetooth_battery"

object Notices {
    const val MAX_NOTICES = 200
    const val TITLE_MAX = 200
    const val TEXT_MAX = 500
    const val FROM_MAX = 80
    const val STATUS_MAX = 40
    const val KEY_MAX = 64
    const val TARGET_MAX = 2000
    private val KINDS = setOf("item", "direct", "test")
    const val MODE_MESSAGE = "message"
    const val MODE_CALL = "call"
    private val LEVELS = setOf("ask", "update", "urgent")

    /**
     * The long poll's address: `<base>/api/android-notices?wait=<s>&events=1&quiet=1` with `after` once a seq is known; the service asks the wait of [PollWait].
     * `events=1` asks for the engine's events too ("Events" in docs/design/android-app.md); an older engine ignores it. `quiet=1` says the app knows
     * quiet notices: the engine hands them only to a poll that says so. `vpn=1` while the VPN is on: the
     * engine runs its twin core and tests the nodes for this phone ("Lifecycle" in docs/design/vpn-engine-core.md); an older engine ignores it.
     */
    fun pollUrl(base: String, after: Long?, waitSeconds: Int = 25, vpn: Boolean = false): String =
        base.trimEnd('/') + "/api/android-notices?" + (if (after != null) "after=$after&" else "") + "wait=$waitSeconds&events=1&quiet=1" + (if (vpn) "&vpn=1" else "")

    /** The address of the engine's own test of the Android notifier (the Settings button of the page does the same). */
    fun testUrl(base: String): String = base.trimEnd('/') + "/api/attention/plugins/android/test"

    /**
     * The answer of one poll. A notice with a missing or bad seq or kind is left out (the rest stay: a kind of a later engine is skipped, never fatal),
     * a field longer than the engine's limits is cut (the engine cuts them too; the app does not trust it), control characters go (a text keeps its line
     * breaks), and at most 200 notices are read. `events` (optional) are read the same way: an entry that is not `{ seq, topic }` is left out, a topic
     * this app does not know is kept here and skipped by [EngineEvents.fresh], at most [EngineEvents.MAX_EVENTS]. `{ reset: true, seq }` is a
     * [PollAnswer.Reset]; anything that is not an object with a whole seq is [PollAnswer.Invalid].
     */
    fun parse(body: String?): PollAnswer {
        if (body == null) return PollAnswer.Invalid
        val value = try {
            Json.parse(body)
        } catch (e: JsonException) {
            return PollAnswer.Invalid
        }
        val map = value as? Map<*, *> ?: return PollAnswer.Invalid
        val seq = wholeNumber(map["seq"]) ?: return PollAnswer.Invalid
        if (map["reset"] == true) return PollAnswer.Reset(seq)
        val list = map["notices"] as? List<*> ?: return PollAnswer.Invalid
        val notices = ArrayList<Notice>()
        val rawNotices = list.take(MAX_NOTICES)
        for (entry in rawNotices) {
            notice(entry as? Map<*, *> ?: continue)?.let { notices.add(it) }
        }
        val rawEvents = (map["events"] as? List<*>)?.take(EngineEvents.MAX_EVENTS) ?: emptyList()
        val events = rawEvents.mapNotNull { EngineEvents.parseOne(it, ::wholeNumber) }
        val skipped = (rawNotices.size - notices.size) + (rawEvents.size - events.size)
        return PollAnswer.Notices(seq, notices, events, EngineNodes.parsePollInfo(map["vpn"]), AppLanguage.parse(map["lang"] as? String), skipped)
    }

    private fun notice(map: Map<*, *>): Notice? {
        val seq = wholeNumber(map["seq"]) ?: return null
        val kind = map["kind"] as? String ?: return null
        if (kind !in KINDS) return null
        val title = line(map["title"], TITLE_MAX)
        val text = lines(map["text"], TEXT_MAX)
        if (title.isEmpty() && text.isEmpty()) return null
        return Notice(
            seq = seq,
            at = line(map["at"], 40),
            kind = kind,
            title = title.ifEmpty { text.lineSequence().first().take(TITLE_MAX) },
            text = text,
            from = line(map["from"], FROM_MAX).ifEmpty { null },
            status = if (kind == "item") line(map["status"], STATUS_MAX).ifEmpty { null } else null,
            key = if (kind == "item") line(map["key"], KEY_MAX).ifEmpty { null } else null,
            target = line(map["target"], TARGET_MAX).ifEmpty { null },
            scheduled = kind == "item" && map["scheduled"] == true,
            // A direct message is never a call; anything but the exact word is a message (an older engine sends no mode).
            mode = if (kind != "direct" && map["mode"] == MODE_CALL) MODE_CALL else MODE_MESSAGE,
            level = (map["level"] as? String)?.takeIf { it in LEVELS },
            quiet = map["quiet"] == true,
            ask = if (kind == "item") Asks.parse(map["ask"], ::lines) else null,
            actKey = if (kind == "item") line(map["act_key"], KEY_MAX).takeIf { Asks.isPageKey(it) } else null,
        )
    }

    /** A whole, non-negative JSON number (the reader gives every number as a Double), else null. */
    private fun wholeNumber(value: Any?): Long? {
        val number = value as? Number ?: return null
        val d = number.toDouble()
        if (d.isNaN() || d.isInfinite() || d < 0 || d != Math.floor(d) || d > 9.0e15) return null
        return d.toLong()
    }

    // Control characters, zero-width and direction marks (as the engine's cleaning does: services/widget-notices.js).
    private fun isControl(ch: Char) = ch.code < 0x20 || ch.code in 0x7F..0x9F || ch.code in 0x200B..0x200F || ch.code in 0x2028..0x202E || ch.code in 0x2066..0x2069

    private fun cut(text: String, max: Int): String {
        if (text.length <= max) return text
        var end = max
        if (end > 0 && Character.isHighSurrogate(text[end - 1])) end -= 1
        return text.substring(0, end)
    }

    private fun line(value: Any?, max: Int): String {
        val text = value as? String ?: return ""
        return cut(text.map { if (isControl(it)) ' ' else it }.joinToString("").replace(Regex("\\s+"), " ").trim(), max)
    }

    private fun lines(value: Any?, max: Int): String {
        val text = value as? String ?: return ""
        val kept = text.replace("\r\n", "\n").replace('\r', '\n').map { if (it == '\n') it else if (isControl(it)) ' ' else it }.joinToString("")
        return cut(kept.lineSequence().joinToString("\n") { it.replace(Regex(" {2,}"), " ").trimEnd() }.replace(Regex("\n{3,}"), "\n\n").trim(), max)
    }

    /**
     * The channel of a notice: a call is "Calls"; a quiet notice of any kind is "Agent updates"; an item that needs the person (`waiting_user`) or a scheduled reminder is "Needs you"; any other item is
     * "Updates"; a message of an agent and the test are "Messages".
     */
    fun channelFor(notice: Notice): NoticeChannel = when {
        notice.mode == MODE_CALL -> NoticeChannel.CALLS
        notice.quiet -> NoticeChannel.AGENT_UPDATES
        notice.kind != "item" -> NoticeChannel.MESSAGES
        notice.scheduled || notice.status == "waiting_user" -> NoticeChannel.NEEDS_YOU
        else -> NoticeChannel.UPDATES
    }

    /** What the lock screen's version of a notification says (the title and text are private); the Android side has the words ("T-Agent: something needs you"). */
    enum class PublicText { NEEDS_YOU, UPDATE, MESSAGE }

    fun publicText(channel: NoticeChannel): PublicText = when (channel) {
        NoticeChannel.NEEDS_YOU -> PublicText.NEEDS_YOU
        NoticeChannel.UPDATES -> PublicText.UPDATE
        NoticeChannel.MESSAGES -> PublicText.MESSAGE
        NoticeChannel.CALLS -> PublicText.NEEDS_YOU
        NoticeChannel.AGENT_UPDATES -> PublicText.MESSAGE
    }

    /** The first id of a notification of a notice; 1 to 99 are the app's own (the ongoing row, the group, sign in again). */
    private const val ID_BASE = 100
    private const val ID_RANGE = 1_000_000
    private const val ID_MESSAGES = 2_000_000
    private const val ID_QUIET = 3_000_000

    /**
     * The Android channel of the app's one ongoing notification, the row of the live connection and the VPN ([OngoingRows]); the channels of
     * [NoticeChannel] are for notices. It keeps the id of the first "Connection" channel, so the person's settings for it stay.
     */
    const val ONGOING_CHANNEL_ID = "connection"

    /** The VPN's own channel before the row was shared: deleted when the channels are made. */
    const val RETIRED_VPN_CHANNEL_ID = "vpn"
    const val GROUP_KEY = "tagent_notices"

    /** The ongoing row: both foreground services (the live connection and the VPN) use this id, so they share one notification. */
    const val ID_ONGOING = 1
    const val ID_GROUP = 2
    const val ID_SIGNED_OUT = 3

    /** The one notification of the call that rings now (a second call replaces it). */
    const val ID_CALL = 4

    /** "Sign in to the main engine": the engine is not the main one and refused the app (MainEngineOnly). */
    const val ID_MAIN_ENGINE_ONLY = 5

    /** "The VPN stopped": the VPN ended with an error (shown once, cleared when it is on again; it stands in for the row the person may hide). */
    const val ID_VPN_STOPPED = 6

    /** "<engine> is too old to send notifications": shown once when the connection finds it, cleared when a poll works. */
    const val ID_ENGINE_TOO_OLD = 7

    /** "Tap to turn the VPN back on": a restore after a restart or an update could not start the VPN without the person (cleared when it is on or turned off). */
    const val ID_VPN_RESTORE = 8

    /** "Turn your VPN back on": the private network's tunnel replaced another VPN and has ended; a tap opens Android's VPN settings (`Notifier.showVpnBack`). */
    const val ID_MESH_VPN_BACK = 10

    /** "Tap to turn the private network back on": a restore could not start the tunnel without the person (cleared when it is up or stopped). */
    const val ID_MESH_RESTORE = 11

    /** A Bluetooth device that runs low (`Notifier.showBattery`): one per device, told apart by the notification's tag. */
    const val ID_BLUETOOTH_BATTERY = 12

    /** The summary of the quiet updates ([QuietUpdates]). */
    const val ID_UPDATES_SUMMARY = 13

    /** The address that does a button's action of an item ([AskActionId.inBackground]). */
    fun actUrl(base: String, key: String): String = base.trimEnd('/') + "/api/attention/plugins/android/items/$key/act"

    /** T-Music's media notification (MusicService: the cover, the title and the controls; "Playback" in docs/design/android-music.md). */
    const val ID_MUSIC = 9

    /**
     * One notification per item: the same key gives the same id, so a new status of the item updates the notification instead of stacking another.
     * A notice without a key (a message, the test) gets an id of its own from its seq; a quiet one from what it says, so a message delivered twice
     * (also after the engine started its seq again) is one notification. Never one of the app's own ids.
     */
    fun idFor(notice: Notice): Int {
        val key = notice.key
        if (key != null) {
            var hash = 17
            for (ch in key) hash = hash * 31 + ch.code
            return ID_BASE + Math.floorMod(hash, ID_RANGE)
        }
        if (notice.quiet) {
            return ID_QUIET + Math.floorMod(listOf(notice.at, notice.from, notice.title, notice.text).hashCode(), ID_RANGE)
        }
        return ID_MESSAGES + Math.floorMod(notice.seq, 1_000_000L).toInt()
    }
}

/** The pause after a failed poll: 2 s, growing by doubling to 60 s. */
object Backoff {
    const val FIRST_SECONDS = 2
    const val MAX_SECONDS = 60

    /** A poll that answered with nothing before this long is followed by a pause, so an engine that ignores `wait` is not asked in a tight loop. */
    const val MIN_POLL_MS = 1000L

    /** How much longer to wait after an empty answer that took [elapsedMs]. */
    fun pauseAfterEmpty(elapsedMs: Long): Long = (MIN_POLL_MS - elapsedMs).coerceIn(0L, MIN_POLL_MS)

    /** The wait after the n-th failure in a row (1 is the first); 0 when there is no failure. */
    fun delaySeconds(failures: Int): Int {
        if (failures <= 0) return 0
        var delay = FIRST_SECONDS
        repeat(failures - 1) { if (delay < MAX_SECONDS) delay = minOf(MAX_SECONDS, delay * 2) }
        return delay
    }
}

/** What the answer of the engine to a poll means. */
enum class PollOutcome {
    /** 200: read the body. */
    ANSWER,

    /** 401 or 403: the login is gone. */
    SIGNED_OUT,

    /** 404: signed out (the engine answers 404 to everything when logged out), or an engine too old to have the endpoint: ask [afterNotFound]. */
    NOT_FOUND,

    /** No answer, a server error, a proxy error, too many requests, anything else: try again later. */
    RETRY,
    ;

    companion object {
        fun of(status: Int?): PollOutcome = when {
            status == null -> RETRY
            status == 200 -> ANSWER
            status == 401 || status == 403 -> SIGNED_OUT
            status == 404 -> NOT_FOUND
            else -> RETRY
        }

        /**
         * After a 404: the status of `GET /api/system/android-app`, which every engine that serves this app has. 200 means the engine is signed in and
         * simply too old for notifications; no answer or a server error means ask again later; anything else (the 404 of a signed-out engine) is signed out.
         */
        fun afterNotFound(statusOfAppInfo: Int?): Resolution = when {
            statusOfAppInfo == 200 -> Resolution.ENGINE_TOO_OLD
            statusOfAppInfo == null || statusOfAppInfo >= 500 -> Resolution.RETRY
            else -> Resolution.SIGNED_OUT
        }
    }

    enum class Resolution { ENGINE_TOO_OLD, RETRY, SIGNED_OUT }
}

/** The state of the live connection, for App settings and the permanent notification. */
/** MAIN_ENGINE_ONLY: the engine is not the main one and refuses the app (MainEngineOnly); the app asks again after 5 minutes. */
enum class NotifyConnection { OFF, CONNECTING, CONNECTED, UNREACHABLE, ENGINE_TOO_OLD, MAIN_ENGINE_ONLY }

/** What a tap on a notification does with its `target`. */
sealed class TargetDecision {
    /** Load this page path of the engine in the web view. */
    data class WebView(val path: String) : TargetDecision()

    /** Another origin: the system browser. */
    data class Browser(val url: String) : TargetDecision()

    /** Nothing to open (no target, or one the app never opens): the app just comes to the front. */
    object Ignore : TargetDecision() {
        override fun toString() = "Ignore"
    }
}

object NoticeTarget {
    /**
     * A page path ('/...': not '//host', no backslash, no control character, at most 2000 characters) or an http(s) address of the engine (any
     * address the app knows for it) opens in the web view; an http(s) address of another origin, without a user name or password, opens in the browser;
     * everything else (javascript:, intent:, file:, data:, t-agent:, a relative text) is ignored. [bases] are the engine's addresses (the one in use first).
     */
    fun decide(target: String?, bases: List<String>): TargetDecision {
        if (target == null || target.isEmpty() || target.length > Notices.TARGET_MAX) return TargetDecision.Ignore
        if (target.any { it.code < 0x20 || it.code in 0x7F..0x9F }) return TargetDecision.Ignore
        if (target.startsWith("/")) {
            return if (target.startsWith("//") || target.contains('\\')) TargetDecision.Ignore else TargetDecision.WebView(target)
        }
        val scheme = Urls.schemeOf(target)
        if (scheme != "http" && scheme != "https") return TargetDecision.Ignore
        val parsed = Urls.parse(target) ?: return TargetDecision.Ignore
        if (parsed.hasUserInfo) return TargetDecision.Ignore
        for (base in bases) {
            if (Urls.sameOrigin(target, base)) {
                val path = Urls.pagePath(target, base) ?: return TargetDecision.Ignore
                return TargetDecision.WebView(path)
            }
        }
        return TargetDecision.Browser(target)
    }
}

/** The saved seq: which notices the app has handled. Kept in the store of the app, so a restart of the service does not show them again. */
object NoticeSeq {
    /**
     * What to ask the engine for: the saved seq, or nothing for a first poll (the engine then answers its latest seq and the app joins at the present,
     * showing nothing old).
     */
    fun after(saved: Long?): Long? = saved

    /**
     * The seq to save after an answer. Notices: the highest of the saved one, the answer's seq and the notices' seq (never lower, so a late or repeated
     * answer cannot make the app show a notice twice). Reset (the engine started again): 0, so the next poll gets what the new engine has made since.
     * An invalid answer keeps what was saved.
     */
    fun next(saved: Long?, answer: PollAnswer): Long? = when (answer) {
        is PollAnswer.Notices -> maxOf(saved ?: 0L, answer.seq, answer.notices.maxOfOrNull { it.seq } ?: 0L, answer.events.maxOfOrNull { it.seq } ?: 0L)
        is PollAnswer.Reset -> 0L
        PollAnswer.Invalid -> saved
    }

    /** The notices of an answer that are new: above the saved seq, in order, each seq once. */
    fun fresh(saved: Long?, notices: List<Notice>): List<Notice> {
        val floor = saved ?: -1L
        val seen = HashSet<Long>()
        return notices.filter { it.seq > floor && seen.add(it.seq) }.sortedBy { it.seq }
    }
}

/**
 * The addresses of the engine in the order to try them: the one that worked last, then the engine's own list ("Reachability" rules: the person's own
 * order, the first address first). One address is current until a poll fails on it; [failed] moves to the next, and answers true once every address
 * has failed in a row (the caller then waits and backs off).
 */
class AddressCycle(urls: List<String>, lastGood: String?) {
    private val order: List<String> = (listOfNotNull(lastGood) + urls).distinct()
    private var index = 0
    private var failuresInRow = 0

    val addresses: List<String> get() = order

    /** The address to poll now; null when the engine has none. */
    fun current(): String? = order.getOrNull(index)

    /** The poll worked on the current address: it stays, and nothing has failed. */
    fun succeeded() {
        failuresInRow = 0
    }

    /** The poll failed on the current address: the next one is current. True when every address has failed in a row. */
    fun failed(): Boolean {
        if (order.isEmpty()) return true
        failuresInRow += 1
        index = (index + 1) % order.size
        if (failuresInRow >= order.size) {
            failuresInRow = 0
            return true
        }
        return false
    }
}

object NotifyPolicy {
    /** The live connection runs while the app is signed in to an engine, notifications are on, and the engine has not said the login is gone. */
    fun shouldRun(signedIn: Boolean, enabled: Boolean, needsSignIn: Boolean): Boolean = signedIn && enabled && !needsSignIn

    /** Android 13 and later asks for the permission once; before, or once asked (answered either way), not again. */
    fun shouldAskPermission(sdk: Int, granted: Boolean, alreadyAsked: Boolean): Boolean = sdk >= 33 && !granted && !alreadyAsked

}

/** What the app tells the engine about itself in the header `X-T-Agent-Device` of a poll (the engine lists it in Settings). */
object DeviceName {
    const val MAX = 60
    const val FALLBACK = "Android phone"

    /**
     * "Pixel 8" for Google/Pixel 8, "Xiaomi 23049PCD8G" for a maker that is not in the model's name: printable ASCII only (a header cannot hold anything
     * else), single spaces, at most 60 characters; "Android phone" when nothing is left.
     */
    fun of(manufacturer: String?, model: String?): String {
        val maker = ascii(manufacturer)
        val name = ascii(model)
        val joined = when {
            name.isEmpty() -> maker
            maker.isEmpty() || name.lowercase().startsWith(maker.lowercase()) -> name
            else -> "$maker $name"
        }
        val shown = joined.ifEmpty { FALLBACK }
        return (if (shown.length > MAX) shown.substring(0, MAX).trim() else shown).ifEmpty { FALLBACK }
    }

    private fun ascii(text: String?): String =
        (text ?: "").map { if (it.code in 0x20..0x7E) it else ' ' }.joinToString("").replace(Regex(" +"), " ").trim()
}

/** What App settings and the service decide from the phone's make. */
object OemHint {
    private val MAKERS = listOf("xiaomi", "redmi", "poco", "huawei", "honor", "oppo", "realme", "oneplus", "vivo", "iqoo")

    /** True for makers whose Android stops background apps on its own unless the person allows it (Auto-start, No restrictions). */
    fun needed(manufacturer: String?): Boolean {
        val maker = manufacturer?.trim()?.lowercase() ?: return false
        return MAKERS.any { maker == it || maker.startsWith("$it ") }
    }
}

/** How many notices of one answer are shown: the newest, so a phone that was off for a day does not get a flood. */
object NoticeLimits {
    const val SHOW_AT_ONCE = 20

    /** Counted apart for the quiet ones and the others, so many quiet updates never push out what needs the person. The order stays. */
    fun toShow(fresh: List<Notice>): List<Notice> {
        val kept = (fresh.filter { it.quiet }.takeLast(SHOW_AT_ONCE) + fresh.filter { !it.quiet }.takeLast(SHOW_AT_ONCE)).map { it.seq }.toSet()
        return fresh.filter { it.seq in kept }
    }
}
