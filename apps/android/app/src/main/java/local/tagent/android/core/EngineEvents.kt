package local.tagent.android.core

// The events of the main engine ("Events" in docs/design/android-app.md): the engine says on the live connection that something the app keeps a copy of
// changed (the profile of the subscription, the apps of the VPN, the skip-ad rules, a new app), and the app fetches it at once, the same fetch the
// matching screen runs. An event is never shown. The Android side is EngineEventRunner.kt; the parsing is in Notices.parse. No android.* import:
// covered by EngineEventsTest.

/** One event of a poll's answer: `{ seq, at, topic, data? }`. [data] is the small JSON object of the engine (`version` of `app-update`, `groups` of `vpn-nodes`). */
data class EngineEvent(val seq: Long, val topic: String, val data: Map<String, Any?> = emptyMap())

/** What the app does for a topic. */
enum class EventAction {
    /** `vpn-profile`: VpnSync.fetchProfile (from the engine's copy, no refresh of the subscription: the engine just did it). */
    FETCH_PROFILE,

    /** `vpn-apps`: VpnSync.fetchApps. */
    FETCH_APPS,

    /** `skip-rules`: the skip-ad rules fetched now (forced, not after 30 minutes); SkipAdService reads the new copy at its next window change. */
    FETCH_SKIP_RULES,

    /** `app-update`: Updater.check(force = true); the download and install rules of "Updates" apply unchanged. */
    CHECK_UPDATE,

    /**
     * `vpn-nodes`: the engine's twin core chose another node in a url-test or fallback group; the choice (its `data`, or `GET /api/android-app/vpn-nodes`
     * when the data did not fit) is pinned in the running core without a restart (EngineNodesRunner).
     */
    APPLY_NODES,

    /** `vpn-files`: the engine's provider files or geo databases changed; the mirror is brought up to date (EngineFilesRunner.sync). */
    FETCH_FILES,

    /** `mesh-wake`: the engine asks this phone to bring the private network's tunnel up (or says it was removed): MeshController.handleEvent. */
    MESH_WAKE,

    /** `clipboard`: the shared clipboard has a new entry, or a switch changed: ClipboardSync.receive. */
    FETCH_CLIPBOARD,
}

object EngineEvents {
    /**
     * The topics this app knows, with what it does for each: the same list as `TOPICS` of services/engine-events.js (test/android-app.test.js checks
     * both). A topic of a later engine that is not here is ignored. Step 2 (the core on the engine) adds its topics here and in the engine's list.
     */
    val ACTIONS: Map<String, EventAction> = linkedMapOf(
        "vpn-profile" to EventAction.FETCH_PROFILE,
        "vpn-apps" to EventAction.FETCH_APPS,
        "skip-rules" to EventAction.FETCH_SKIP_RULES,
        "app-update" to EventAction.CHECK_UPDATE,
        "vpn-nodes" to EventAction.APPLY_NODES,
        "vpn-files" to EventAction.FETCH_FILES,
        "mesh-wake" to EventAction.MESH_WAKE,
        "clipboard" to EventAction.FETCH_CLIPBOARD,
    )

    const val MAX_EVENTS = 50
    const val TOPIC_MAX = 40

    fun actionFor(topic: String): EventAction? = ACTIONS[topic]

    /**
     * The events of an answer that are new and known: above the saved seq, a topic this app knows, the latest of each topic once, oldest first.
     * [saved] null (a first poll) takes none: the app does its ordinary fetches at start anyway.
     */
    fun fresh(saved: Long?, events: List<EngineEvent>): List<EngineEvent> {
        if (saved == null) return emptyList()
        val latest = LinkedHashMap<String, EngineEvent>()
        for (event in events) {
            if (event.seq <= saved || actionFor(event.topic) == null) continue
            val before = latest[event.topic]
            if (before == null || event.seq > before.seq) latest[event.topic] = event
        }
        return latest.values.sortedBy { it.seq }
    }

    /**
     * Whether `app-update` is worth a check: its `version` is newer than this app's (an event without a readable version is checked: the engine knows
     * better). [isNewer] compares two versions (VersionCompare.isNewer).
     */
    fun updateWorthChecking(event: EngineEvent, appVersion: String, isNewer: (String, String) -> Boolean): Boolean {
        val version = event.data["version"] as? String ?: return true
        return isNewer(version, appVersion)
    }

    /** Reads one entry of `events`; null for anything that is not `{ seq: whole, topic: text }`. Unknown topics are kept here and dropped by [fresh]. */
    internal fun parseOne(entry: Any?, wholeNumber: (Any?) -> Long?): EngineEvent? {
        val map = entry as? Map<*, *> ?: return null
        val seq = wholeNumber(map["seq"]) ?: return null
        val topic = map["topic"] as? String ?: return null
        if (topic.isEmpty() || topic.length > TOPIC_MAX) return null
        val data = (map["data"] as? Map<*, *>)?.entries?.mapNotNull { (key, value) -> (key as? String)?.let { it to value } }?.toMap() ?: emptyMap()
        return EngineEvent(seq, topic, data)
    }
}

/**
 * Applying a new profile or app list to a running VPN ("Applying a change" in docs/design/android-vpn.md). A new profile is first tried as a reload of the
 * running core ([VpnReload]): it keeps the tunnel and the open connections, so it is done at once, screen on or off. Anything else (the app list, which the
 * Builder of the tunnel takes, a profile that changed more than a reload takes, a reload that failed) is a restart of the tunnel, which drops every connection
 * once, so it is never done under the person's hands: with the screen off it is done at once; with the screen on it waits for the screen to go off, or for
 * "Apply now" on the VPN screen; a VPN that is off uses the new data at its next start.
 */
object VpnApply {
    enum class Decision {
        /** Restart the tunnel now. */
        RESTART,

        /** Keep it pending: the VPN screen says so and offers "Apply now"; the screen going off applies it. */
        WAIT,

        /** Nothing to do: the VPN is off and its next start reads the new data. */
        NOTHING,

        /** Take the new profile into the running core in place, at once ([VpnReload]); when that cannot be done, [onNewData] is asked again without [what]. */
        RELOAD,
    }

    /** What changed, for the VPN screen's line. */
    enum class Pending { PROFILE, APPS, BOTH }

    /**
     * A new profile or app list was kept on the phone. With [what] = PROFILE a running VPN reloads at once: the reload does not touch the tunnel or the open
     * connections, so it does not wait for the screen to go off (a new connection that starts in the few milliseconds of the reload is refused once and
     * the app tries again). Without [what], or for the app list, the rule of a restart: at once with the screen off, otherwise it waits.
     */
    fun onNewData(vpnRunning: Boolean, screenOn: Boolean, what: Pending? = null): Decision = when {
        !vpnRunning -> Decision.NOTHING
        what == Pending.PROFILE -> Decision.RELOAD
        !screenOn -> Decision.RESTART
        else -> Decision.WAIT
    }

    /** The reload could not be made (more than a reload takes changed, or the core refused it): the rule of a restart. */
    fun onReloadFailed(vpnRunning: Boolean, screenOn: Boolean): Decision = onNewData(vpnRunning, screenOn)

    /** A reload took the new profile in: what was waiting for the profile is done; a waiting change of the apps still waits. */
    fun afterReload(pending: Pending?): Pending? = when (pending) {
        Pending.APPS, Pending.BOTH -> Pending.APPS
        else -> null
    }

    /** The screen went off: a pending change of a running VPN is applied now. */
    fun onScreenOff(pending: Pending?, vpnRunning: Boolean): Decision = when {
        pending == null -> Decision.NOTHING
        !vpnRunning -> Decision.NOTHING
        else -> Decision.RESTART
    }

    /** The person tapped "Apply now". */
    fun onApplyNow(pending: Pending?, vpnRunning: Boolean): Decision = onScreenOff(pending, vpnRunning)

    /** Adds what changed now to what is pending. */
    fun merge(pending: Pending?, added: Pending): Pending = when {
        pending == null || pending == added -> added
        else -> Pending.BOTH
    }
}
