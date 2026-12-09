package local.tagent.android.core

// The app's one ongoing notification ("The ongoing notification" in docs/design/android-app.md): the live connection of the notifications
// (NotificationService) and the VPN (MihomoVpnService) share one row. What the row shows for each pair of states is decided here; OngoingNotice.kt draws it
// and posts it for whichever of the two services changed. No android.* import: covered by OngoingRowTest.

/** What the VPN shows in the row. STOPPING counts as OFF: the VPN's service is about to leave the row. */
enum class VpnPhase { OFF, STARTING, ON }

/** One line of the row: which text and its arguments (the Android side maps [kind] to a string resource). */
data class RowLine(val kind: Kind, val args: List<String> = emptyList()) {
    enum class Kind {
        /** The connection's state, as the title; the argument is the engine's name. */
        CONNECTING,
        CONNECTED,
        UNREACHABLE,
        TOO_OLD,
        MAIN_ENGINE_ONLY,

        /** "T-Agent VPN": the title while only the VPN runs. */
        VPN_TITLE,

        /** The text under "T-Agent VPN" (only the VPN runs): starting, on, or the speed (arguments: up, down). */
        VPN_STARTING,
        VPN_ON,
        VPN_SPEED,

        /** The text under the connection's title (both run): "VPN starting…", "VPN on", "VPN · Up … · Down …". */
        WITH_VPN_STARTING,
        WITH_VPN_ON,
        WITH_VPN_SPEED,
    }
}

/** The row's buttons. */
enum class RowAction {
    /** "Turn off": opens App settings, where the switch of the notifications is (the connection alone). */
    TURN_OFF,

    /** "Turn off VPN": stops the VPN at once. */
    TURN_OFF_VPN,

    /** "Notification settings": the connection's button next to "Turn off VPN" (it opens App settings, as "Turn off" does). */
    NOTIFICATION_SETTINGS,
}

/** What a tap on the row opens. */
enum class RowTap {
    /** The app (as a notice without a target: it comes to the front, after its lock). */
    APP,

    /** The VPN screen. */
    VPN_SCREEN,
}

data class OngoingRow(val title: RowLine, val text: RowLine?, val actions: List<RowAction>, val tap: RowTap)

object OngoingRows {
    /**
     * The row for the connection's state and the VPN's phase; null when neither runs (there is no row). [engineName] names the engine in the connection's
     * title; [traffic] is the VPN's speed now, shown only while it is on.
     * - The connection alone: its state as the title ("T-Agent connected to T01"), no text, "Turn off", a tap opens the app.
     * - The VPN alone: "T-Agent VPN", the text starting, on or the speed, "Turn off VPN", a tap opens the VPN screen.
     * - Both: the connection's title, the VPN as the text ("VPN · Up 12 KB/s · Down 1.2 MB/s"), "Turn off VPN" and "Notification settings", a tap opens the app.
     */
    fun of(connection: NotifyConnection, engineName: String, vpn: VpnPhase, traffic: MihomoApi.Traffic?): OngoingRow? {
        val title = connectionLine(connection, engineName)
        val speed = if (vpn == VpnPhase.ON && traffic != null) listOf(MihomoApi.perSecond(traffic.up), MihomoApi.perSecond(traffic.down)) else null
        return when {
            title == null && vpn == VpnPhase.OFF -> null
            vpn == VpnPhase.OFF -> OngoingRow(title!!, null, listOf(RowAction.TURN_OFF), RowTap.APP)
            title == null -> OngoingRow(
                RowLine(RowLine.Kind.VPN_TITLE),
                when {
                    vpn == VpnPhase.STARTING -> RowLine(RowLine.Kind.VPN_STARTING)
                    speed == null -> RowLine(RowLine.Kind.VPN_ON)
                    else -> RowLine(RowLine.Kind.VPN_SPEED, speed)
                },
                listOf(RowAction.TURN_OFF_VPN),
                RowTap.VPN_SCREEN,
            )
            else -> OngoingRow(
                title,
                when {
                    vpn == VpnPhase.STARTING -> RowLine(RowLine.Kind.WITH_VPN_STARTING)
                    speed == null -> RowLine(RowLine.Kind.WITH_VPN_ON)
                    else -> RowLine(RowLine.Kind.WITH_VPN_SPEED, speed)
                },
                listOf(RowAction.TURN_OFF_VPN, RowAction.NOTIFICATION_SETTINGS),
                RowTap.APP,
            )
        }
    }

    /** The connection's title; null while it does not run. */
    private fun connectionLine(connection: NotifyConnection, engineName: String): RowLine? = when (connection) {
        NotifyConnection.OFF -> null
        NotifyConnection.CONNECTING -> RowLine(RowLine.Kind.CONNECTING, listOf(engineName))
        NotifyConnection.CONNECTED -> RowLine(RowLine.Kind.CONNECTED, listOf(engineName))
        NotifyConnection.UNREACHABLE -> RowLine(RowLine.Kind.UNREACHABLE, listOf(engineName))
        NotifyConnection.ENGINE_TOO_OLD -> RowLine(RowLine.Kind.TOO_OLD, listOf(engineName))
        NotifyConnection.MAIN_ENGINE_ONLY -> RowLine(RowLine.Kind.MAIN_ENGINE_ONLY, listOf(engineName))
    }

    /**
     * The states a service shows in its first notification (`startForeground`, which must come at once): the starting service at least as "starting",
     * the other as it is now. A service that runs already keeps its state (a second start of the connection while it is connected stays "connected").
     */
    fun startingConnection(current: NotifyConnection): NotifyConnection = if (current == NotifyConnection.OFF) NotifyConnection.CONNECTING else current

    fun startingVpn(current: VpnPhase): VpnPhase = if (current == VpnPhase.OFF) VpnPhase.STARTING else current
}
