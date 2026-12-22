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

        /** The text under "T-Agent VPN" (only the VPN runs): starting or on. No speed: the user's choice (2026-12-10), to save power. */
        VPN_STARTING,
        VPN_ON,

        /** The text under the connection's title (both run): "VPN starting…", "VPN on". */
        WITH_VPN_STARTING,
        WITH_VPN_ON,

        /** "Remote ADB": the title while only Remote ADB runs ("Remote ADB" in docs/design/android-remote-adb.md), and its text under it. */
        ADB_TITLE,
        ADB_ON,

        /** The text under the connection's title when Remote ADB runs next to it and the VPN does not. */
        WITH_ADB_ON,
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

    /** "Turn off Remote ADB": stops the forwarding at once. */
    TURN_OFF_ADB,

    /** "Send clipboard": sends this phone's clipboard to the shared clipboard. */
    SEND_CLIPBOARD,
}

/** What a tap on the row opens. */
enum class RowTap {
    /** The app (as a notice without a target: it comes to the front, after its lock). */
    APP,

    /** The VPN screen. */
    VPN_SCREEN,

    /** The Remote ADB screen. */
    ADB_SCREEN,
}

data class OngoingRow(val title: RowLine, val text: RowLine?, val actions: List<RowAction>, val tap: RowTap)

/** What [OngoingRows.post] decides: post the row, nothing (it is shown already), leave it out (the person hid it), or remove it (nothing runs). */
enum class RowPost { NOTIFY, NONE, LEAVE_OUT, CANCEL }

/**
 * The notices that stand for a state the person must know about even with the ongoing row hidden ("Nothing lives only in the row" in
 * docs/design/android-app.md): the VPN stopped with an error, the engine too old for notifications. Shown once when the state begins, cleared when it ends,
 * nothing while it lasts (so a retry every 5 minutes does not alert again).
 */
object StateNotices {
    enum class Change { SHOW, CLEAR, NONE }

    fun change(was: Boolean, now: Boolean): Change = when {
        !was && now -> Change.SHOW
        was && !now -> Change.CLEAR
        else -> Change.NONE
    }
}

object OngoingRows {
    /**
     * The row for the connection's state and the VPN's phase; null when neither runs (there is no row). [engineName] names the engine in the connection's
     * title. The row changes only when a state changes, never on a timer: it shows no speed (the user, 2026-12-10: "I can do without the speed refresh").
     * - The connection alone: its state as the title ("T-Agent connected to T01"), no text, "Turn off", a tap opens the app.
     * - The VPN alone: "T-Agent VPN", the text starting or on, "Turn off VPN", a tap opens the VPN screen.
     * - Both: the connection's title, the VPN as the text ("VPN starting…", "VPN on"), "Turn off VPN" and "Notification settings", a tap opens the app.
     * - Remote ADB ([adb]) on top of those: alone it is its own row ("Remote ADB", "Forwarding adb to the engine", "Turn off Remote ADB", a tap opens its screen);
     *   next to the others it adds the button "Turn off Remote ADB", and says "Remote ADB on" as the text when nothing else is.
     */
    fun of(connection: NotifyConnection, engineName: String, vpn: VpnPhase, adb: Boolean = false, clipboard: Boolean = false): OngoingRow? {
        val row = withAdb(connection, engineName, vpn, adb) ?: return null
        // Only with the connection (receiving runs on it). Android shows three buttons: the connection's own makes room.
        if (!clipboard || connection == NotifyConnection.OFF) return row
        val actions = listOf(RowAction.SEND_CLIPBOARD) + row.actions
        val fitting = if (actions.size <= MAX_ACTIONS) actions else actions.filter { it != RowAction.NOTIFICATION_SETTINGS && it != RowAction.TURN_OFF }
        return row.copy(actions = fitting.take(MAX_ACTIONS))
    }

    private const val MAX_ACTIONS = 3

    private fun withAdb(connection: NotifyConnection, engineName: String, vpn: VpnPhase, adb: Boolean): OngoingRow? {
        val base = withoutAdb(connection, engineName, vpn)
        if (!adb) return base
        if (base == null) return OngoingRow(RowLine(RowLine.Kind.ADB_TITLE), RowLine(RowLine.Kind.ADB_ON), listOf(RowAction.TURN_OFF_ADB), RowTap.ADB_SCREEN)
        return base.copy(text = base.text ?: RowLine(RowLine.Kind.WITH_ADB_ON), actions = base.actions + RowAction.TURN_OFF_ADB)
    }

    private fun withoutAdb(connection: NotifyConnection, engineName: String, vpn: VpnPhase): OngoingRow? {
        val title = connectionLine(connection, engineName)
        return when {
            title == null && vpn == VpnPhase.OFF -> null
            vpn == VpnPhase.OFF -> OngoingRow(title!!, null, listOf(RowAction.TURN_OFF), RowTap.APP)
            title == null -> OngoingRow(
                RowLine(RowLine.Kind.VPN_TITLE),
                RowLine(if (vpn == VpnPhase.STARTING) RowLine.Kind.VPN_STARTING else RowLine.Kind.VPN_ON),
                listOf(RowAction.TURN_OFF_VPN),
                RowTap.VPN_SCREEN,
            )
            else -> OngoingRow(
                title,
                RowLine(if (vpn == VpnPhase.STARTING) RowLine.Kind.WITH_VPN_STARTING else RowLine.Kind.WITH_VPN_ON),
                listOf(RowAction.TURN_OFF_VPN, RowAction.NOTIFICATION_SETTINGS),
                RowTap.APP,
            )
        }
    }

    /**
     * What to post for a row ("Hiding the ongoing notification" in docs/design/android-app.md). The person hides the row by turning its channel off in Android's
     * settings ([channelBlocked]): the services still call `startForeground` (Android requires it, and drops a post to a blocked channel without stopping the
     * service), but nothing else is posted while it is hidden. Otherwise a row is posted only when it differs from the one shown.
     */
    fun post(row: OngoingRow?, shown: OngoingRow?, channelBlocked: Boolean): RowPost = when {
        row == null -> RowPost.CANCEL
        channelBlocked -> RowPost.LEAVE_OUT
        row == shown -> RowPost.NONE
        else -> RowPost.NOTIFY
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
