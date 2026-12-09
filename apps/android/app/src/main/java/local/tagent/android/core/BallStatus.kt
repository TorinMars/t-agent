package local.tagent.android.core

// The floating ball's status dot ("Status dot" in docs/design/android-floating-ball.md): one dot for the app's background parts, the live connection of the
// notifications and the VPN, the worst state wins. The same inputs as the ongoing notification (core/OngoingRow.kt), so the dot says what the row says
// when the row is hidden. No android.* import: covered by BallStatusTest.

/** The dot's colour, from the best to the worst. */
enum class DotColor { GREEN, AMBER, RED }

/** What the VPN is doing, as VpnRuntime.Status. */
enum class BallVpn { OFF, STARTING, ON, STOPPING }

/** Which screen explains a part of the status (the Status row of Settings opens it). */
enum class StatusScreen { NOTIFICATIONS, VPN }

/** One part of the status: its colour, what it is (the Android side maps [kind] to a string) and the screen that explains it. */
data class StatusPart(val color: DotColor, val kind: Kind, val screen: StatusScreen) {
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

/** The dot: its colour (the worst of the parts) and the parts, the worst first. */
data class BallStatus(val color: DotColor, val parts: List<StatusPart>) {
    /** The parts that are not green: the words the Status row shows. */
    val problems: List<StatusPart> get() = parts.filter { it.color != DotColor.GREEN }

    companion object {
        /**
         * The status of the background parts; null when nothing is on (no dot).
         * - [notifications]: the app is signed in and the switch "Notifications" is on (the connection should run). [needsSignIn]: the engine said the login is
         *   gone (the connection stopped and waits). [mainEngineOnly]: the engine said it is not the main one (kept until an answer works, as App settings ›
         *   Notifications reads it). [connection]: its state now (OFF while it should run counts as starting: the service has not started yet).
         * - [vpn] and [vpnProblem]: the VPN's status and why it stopped (VpnRuntime.problem; it counts only while the VPN is off).
         * The worst part wins (red over amber over green); between parts of the same colour the connection comes first.
         */
        fun of(notifications: Boolean, needsSignIn: Boolean, mainEngineOnly: Boolean, connection: NotifyConnection, vpn: BallVpn, vpnProblem: String?): BallStatus? {
            val parts = listOfNotNull(
                if (notifications) connectionPart(needsSignIn, mainEngineOnly, connection) else null,
                vpnPart(vpn, vpnProblem),
            ).sortedByDescending { it.color.ordinal }
            if (parts.isEmpty()) return null
            return BallStatus(parts.first().color, parts)
        }

        private fun connectionPart(needsSignIn: Boolean, mainEngineOnly: Boolean, connection: NotifyConnection): StatusPart {
            fun part(color: DotColor, kind: StatusPart.Kind) = StatusPart(color, kind, StatusScreen.NOTIFICATIONS)
            if (needsSignIn) return part(DotColor.RED, StatusPart.Kind.SIGNED_OUT)
            if (mainEngineOnly) return part(DotColor.RED, StatusPart.Kind.MAIN_ENGINE_ONLY)
            return when (connection) {
                NotifyConnection.CONNECTED -> part(DotColor.GREEN, StatusPart.Kind.CONNECTED)
                NotifyConnection.OFF, NotifyConnection.CONNECTING -> part(DotColor.AMBER, StatusPart.Kind.CONNECTING)
                NotifyConnection.UNREACHABLE -> part(DotColor.AMBER, StatusPart.Kind.UNREACHABLE)
                NotifyConnection.MAIN_ENGINE_ONLY -> part(DotColor.RED, StatusPart.Kind.MAIN_ENGINE_ONLY)
                NotifyConnection.ENGINE_TOO_OLD -> part(DotColor.RED, StatusPart.Kind.ENGINE_TOO_OLD)
            }
        }

        private fun vpnPart(vpn: BallVpn, problem: String?): StatusPart? {
            fun part(color: DotColor, kind: StatusPart.Kind) = StatusPart(color, kind, StatusScreen.VPN)
            return when (vpn) {
                BallVpn.ON -> part(DotColor.GREEN, StatusPart.Kind.VPN_ON)
                BallVpn.STARTING -> part(DotColor.AMBER, StatusPart.Kind.VPN_STARTING)
                BallVpn.STOPPING -> part(DotColor.AMBER, StatusPart.Kind.VPN_STOPPING)
                BallVpn.OFF -> if (problem.isNullOrBlank()) null else part(DotColor.RED, StatusPart.Kind.VPN_STOPPED)
            }
        }
    }
}

/**
 * Where and how large the dot is drawn on the ball (BallView): a filled circle whose centre sits on the ball's edge at [ANGLE_DEG] (top right), with a
 * [RING_DP] ring in the ball's surface colour around it. Red is larger than green and amber, so it does not rely on colour alone. All in dp, from the ball's
 * centre (y grows downward).
 */
object BallDot {
    const val DIAMETER_DP = 8f
    const val RED_DIAMETER_DP = 10f
    const val RING_DP = 1.5f
    const val ANGLE_DEG = 45.0

    fun diameter(color: DotColor): Float = if (color == DotColor.RED) RED_DIAMETER_DP else DIAMETER_DP

    /** The dot's centre from the ball's centre, for a ball of [ballDp]. */
    fun centre(ballDp: Float): Pair<Float, Float> {
        val r = ballDp / 2f
        val a = Math.toRadians(ANGLE_DEG)
        return (r * Math.cos(a)).toFloat() to (-r * Math.sin(a)).toFloat()
    }

    /** The dot's outer radius, its ring included. */
    fun outerRadius(color: DotColor): Float = diameter(color) / 2f + RING_DP

    /** How far the dot reaches from the ball's centre to the right and to the top (its ring included). */
    fun reach(ballDp: Float, color: DotColor): Pair<Float, Float> {
        val (x, y) = centre(ballDp)
        return (x + outerRadius(color)) to (-y + outerRadius(color))
    }
}
