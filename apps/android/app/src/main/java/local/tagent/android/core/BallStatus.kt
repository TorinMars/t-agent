package local.tagent.android.core

// The floating ball's status ("Status on the edge" in docs/design/android-floating-ball.md): the state of the app's three background parts, the VPN, the live
// connection of the notifications and skipping ads; the ball shows each on its own segment of the edge line or arc of its ring (PartLook, EdgeParts in
// core/BallLook.kt), and the worst state wins where one state is needed (the words, TalkBack). The same inputs as the ongoing
// notification (core/OngoingRow.kt) for the first two, so the ball says what the row says when the row is hidden. No android.* import: covered by BallStatusTest.

/** How a part is doing, from the best to the worst: working (the ball's look does not change), trying (an orange ring), needs the person (a red ring). */
enum class StatusLevel { WORKING, TRYING, NEEDS_YOU }

/** What the VPN is doing, as VpnRuntime.Status. */
enum class BallVpn { OFF, STARTING, ON, STOPPING }

/** Which screen explains a part of the status (the Status row of Settings opens it). */
enum class StatusScreen { NOTIFICATIONS, VPN, SKIP_ADS }

/** The three parts the ball shows, in the order of the edge line from the top (and of the checkboxes in App settings). */
enum class BallPart(val screen: StatusScreen) {
    VPN(StatusScreen.VPN),
    NOTIFICATIONS(StatusScreen.NOTIFICATIONS),
    SKIP_ADS(StatusScreen.SKIP_ADS),
}

/**
 * Skipping ads as the ball sees it ("Status on the edge" in docs/design/android-floating-ball.md): the app has no switch of its own for it, the switch is the
 * accessibility service in Android's settings. [switchOn]: the person turned it on there (the service is in the enabled list); [running]: the system has
 * bound it in this process.
 */
enum class SkipAdsState {
    /** The service is off in Android's settings: nothing to show. */
    OFF,

    /** On, and the system runs it. */
    WORKING,

    /** On in Android's settings, but the system does not run it (stopped, not granted): it needs the person. */
    SERVICE_OFF;

    companion object {
        fun of(switchOn: Boolean, running: Boolean): SkipAdsState = if (!switchOn) OFF else if (running) WORKING else SERVICE_OFF
    }
}

/** Android's list of the accessibility services that are switched on (`enabled_accessibility_services`): colon-separated component names. */
object AccessibilityList {
    /** Whether [list] holds the service [className] of [packageName]; both forms of a name count (`pkg/.Name`, `pkg/pkg.Name`). */
    fun contains(list: String?, packageName: String, className: String): Boolean {
        if (list.isNullOrBlank()) return false
        return list.split(':').any { entry ->
            val slash = entry.indexOf('/')
            if (slash <= 0) return@any false
            val owner = entry.substring(0, slash).trim()
            val name = entry.substring(slash + 1).trim().let { if (it.startsWith(".")) owner + it else it }
            owner == packageName && name == className
        }
    }
}

/** One part of the status: its level, what it is (the Android side maps [kind] to a string) and the screen that explains it. */
data class StatusPart(val level: StatusLevel, val kind: Kind, val screen: StatusScreen) {
    /** The part of the ball this is. */
    val part: BallPart get() = BallPart.values().first { it.screen == screen }

    enum class Kind {
        /** The connection of the notifications works; the argument of its text is the engine's name. */
        CONNECTED,

        /** It is starting, or retrying after an answer that did not come (it tries again by itself). */
        CONNECTING,
        UNREACHABLE,

        /** It stopped and waits for the person: the engine ended the login, it asks for the main engine, or it is too old. */
        SIGNED_OUT,
        MAIN_ENGINE_ONLY,
        ENGINE_TOO_OLD,

        /** The VPN runs, starts or stops. */
        VPN_ON,
        VPN_STARTING,
        VPN_STOPPING,

        /** The VPN stopped by itself or could not start: the argument of its text is VpnRuntime.problem. */
        VPN_STOPPED,

        /** Skipping ads runs, or its accessibility service is switched on but not running (turn it on again in Android's settings). */
        SKIP_ON,
        SKIP_NEEDS_SERVICE,
    }
}

/** The status: its level (the worst of the parts) and the parts that are on, the worst first. A part that is off is not in the list. */
data class BallStatus(val level: StatusLevel, val parts: List<StatusPart>) {
    /** The parts that are not working: the words the Status rows show. */
    val problems: List<StatusPart> get() = parts.filter { it.level != StatusLevel.WORKING }

    /** How [part] looks on the line and the ring: OFF while it is not on. */
    fun look(part: BallPart): PartLook = parts.firstOrNull { it.part == part }?.let { PartLook.of(it.level) } ?: PartLook.OFF

    /** The parts that are not working among those the person chose to show, the worst first: what TalkBack says. */
    fun problems(shown: Set<BallPart>): List<StatusPart> = problems.filter { it.part in shown }

    companion object {
        /**
         * The status of the background parts; null when nothing is on (the plain look).
         * - [notifications]: the app is signed in and the switch "Notifications" is on (the connection should run). [needsSignIn]: the engine said the login is
         *   gone (the connection stopped and waits). [mainEngineOnly]: the engine said it is not the main one (kept until an answer works, as App settings ›
         *   Notifications reads it). [connection]: its state now (OFF while it should run counts as starting: the service has not started yet). The line and the
         *   ring pass the calm state of [LinkTrail]; null: nothing is known yet, so the part adds nothing (it is drawn off) unless it needs the person.
         * - [vpn] and [vpnProblem]: the VPN's status and why it stopped (VpnRuntime.problem; it counts only while the VPN is off).
         * - [skip]: skipping ads ([SkipAdsState.of]).
         * The worst part wins (needs you over trying over working); between parts of the same level the connection comes first, then the VPN, then skipping ads.
         */
        fun of(
            notifications: Boolean, needsSignIn: Boolean, mainEngineOnly: Boolean, connection: NotifyConnection?, vpn: BallVpn, vpnProblem: String?,
            skip: SkipAdsState,
        ): BallStatus? {
            val parts = listOfNotNull(
                if (notifications && (connection != null || needsSignIn || mainEngineOnly)) connectionPart(needsSignIn, mainEngineOnly, connection ?: NotifyConnection.CONNECTING) else null,
                vpnPart(vpn, vpnProblem),
                skipPart(skip),
            ).sortedByDescending { it.level.ordinal }
            if (parts.isEmpty()) return null
            return BallStatus(parts.first().level, parts)
        }

        private fun connectionPart(needsSignIn: Boolean, mainEngineOnly: Boolean, connection: NotifyConnection): StatusPart {
            fun part(level: StatusLevel, kind: StatusPart.Kind) = StatusPart(level, kind, StatusScreen.NOTIFICATIONS)
            if (needsSignIn) return part(StatusLevel.NEEDS_YOU, StatusPart.Kind.SIGNED_OUT)
            if (mainEngineOnly) return part(StatusLevel.NEEDS_YOU, StatusPart.Kind.MAIN_ENGINE_ONLY)
            return when (connection) {
                NotifyConnection.CONNECTED -> part(StatusLevel.WORKING, StatusPart.Kind.CONNECTED)
                NotifyConnection.OFF, NotifyConnection.CONNECTING -> part(StatusLevel.TRYING, StatusPart.Kind.CONNECTING)
                NotifyConnection.UNREACHABLE -> part(StatusLevel.TRYING, StatusPart.Kind.UNREACHABLE)
                NotifyConnection.MAIN_ENGINE_ONLY -> part(StatusLevel.NEEDS_YOU, StatusPart.Kind.MAIN_ENGINE_ONLY)
                NotifyConnection.ENGINE_TOO_OLD -> part(StatusLevel.NEEDS_YOU, StatusPart.Kind.ENGINE_TOO_OLD)
            }
        }

        private fun vpnPart(vpn: BallVpn, problem: String?): StatusPart? {
            fun part(level: StatusLevel, kind: StatusPart.Kind) = StatusPart(level, kind, StatusScreen.VPN)
            return when (vpn) {
                BallVpn.ON -> part(StatusLevel.WORKING, StatusPart.Kind.VPN_ON)
                BallVpn.STARTING -> part(StatusLevel.TRYING, StatusPart.Kind.VPN_STARTING)
                BallVpn.STOPPING -> part(StatusLevel.TRYING, StatusPart.Kind.VPN_STOPPING)
                BallVpn.OFF -> if (problem.isNullOrBlank()) null else part(StatusLevel.NEEDS_YOU, StatusPart.Kind.VPN_STOPPED)
            }
        }

        private fun skipPart(skip: SkipAdsState): StatusPart? {
            fun part(level: StatusLevel, kind: StatusPart.Kind) = StatusPart(level, kind, StatusScreen.SKIP_ADS)
            return when (skip) {
                SkipAdsState.OFF -> null
                SkipAdsState.WORKING -> part(StatusLevel.WORKING, StatusPart.Kind.SKIP_ON)
                SkipAdsState.SERVICE_OFF -> part(StatusLevel.NEEDS_YOU, StatusPart.Kind.SKIP_NEEDS_SERVICE)
            }
        }
    }
}
