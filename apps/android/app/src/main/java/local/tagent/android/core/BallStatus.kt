package local.tagent.android.core

// The floating ball's status ("Status on the edge" in docs/design/android-floating-ball.md): one state for the app's background parts, the live connection
// of the notifications and the VPN, the worst state wins; the ball shows it on its ring (BallEdge in core/BallLook.kt). The same inputs as the ongoing
// notification (core/OngoingRow.kt), so the ball says what the row says when the row is hidden. No android.* import: covered by BallStatusTest.

/** How a part is doing, from the best to the worst: working (the ball's look does not change), trying (an orange ring), needs the person (a red ring). */
enum class StatusLevel { WORKING, TRYING, NEEDS_YOU }

/** What the VPN is doing, as VpnRuntime.Status. */
enum class BallVpn { OFF, STARTING, ON, STOPPING }

/** Which screen explains a part of the status (the Status row of Settings opens it). */
enum class StatusScreen { NOTIFICATIONS, VPN }

/** One part of the status: its level, what it is (the Android side maps [kind] to a string) and the screen that explains it. */
data class StatusPart(val level: StatusLevel, val kind: Kind, val screen: StatusScreen) {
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
    }
}

/** The status: its level (the worst of the parts) and the parts, the worst first. */
data class BallStatus(val level: StatusLevel, val parts: List<StatusPart>) {
    /** The parts that are not working: the words the Status rows show. */
    val problems: List<StatusPart> get() = parts.filter { it.level != StatusLevel.WORKING }

    companion object {
        /**
         * The status of the background parts; null when nothing is on (the plain look).
         * - [notifications]: the app is signed in and the switch "Notifications" is on (the connection should run). [needsSignIn]: the engine said the login is
         *   gone (the connection stopped and waits). [mainEngineOnly]: the engine said it is not the main one (kept until an answer works, as App settings ›
         *   Notifications reads it). [connection]: its state now (OFF while it should run counts as starting: the service has not started yet).
         * - [vpn] and [vpnProblem]: the VPN's status and why it stopped (VpnRuntime.problem; it counts only while the VPN is off).
         * The worst part wins (needs you over trying over working); between parts of the same level the connection comes first.
         */
        fun of(notifications: Boolean, needsSignIn: Boolean, mainEngineOnly: Boolean, connection: NotifyConnection, vpn: BallVpn, vpnProblem: String?): BallStatus? {
            val parts = listOfNotNull(
                if (notifications) connectionPart(needsSignIn, mainEngineOnly, connection) else null,
                vpnPart(vpn, vpnProblem),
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
    }
}
