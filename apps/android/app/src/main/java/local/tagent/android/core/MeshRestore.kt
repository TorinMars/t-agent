package local.tagent.android.core

/**
 * The private network coming back by itself ("Coming back after an update, a restart and the end of the process" in docs/design/private-network.md): after the app is
 * updated, after the phone restarts and after the app's process ended while the tunnel was up. What is kept is "was up" (MeshStore.wasUp); these rules decide what
 * each stop does with it, and whether a restore may start the tunnel without the person or has to ask for a tap. Covered by MeshRestoreTest.
 */
object MeshRestore {
    /** What brought the app back: after an update, after a restart of the phone, Android's restart of the tunnel's service, or the app's live connection or main screen starting. */
    enum class Reason { UPDATE, BOOT, RESTART, APP }

    enum class Action { NOTHING, START, ASK }

    /** Codes of why a restore needs the person, next to the ones of [MeshReason] that it shares (no-helper, start-refused, establish-failed, helper-failed). */
    const val NEEDS_CONSENT = "restore-consent"
    const val OTHER_VPN = "restore-other-vpn"
    /** The T-Agent VPN that carried the private network ended, and its own VPN cannot take over without the person. */
    const val VPN_ENDED = "vpn-ended"

    data class Decision(val action: Action, val problem: String? = null, val way: MeshWay = MeshWay.SYSTEM)

    /**
     * The state as it is read. Before this version nothing recorded it: when nothing is saved yet, a helper that was running when the process ended (its pid is still
     * saved; every orderly stop clears it) means the tunnel was up, so the first update to this version brings it back.
     */
    fun wanted(saved: Boolean?, lastHelperPid: Int): Boolean = saved ?: (lastHelperPid > 0)

    /** "Was up" after a stop for [reason]: an orderly stop (the person, the idle time, removed by the engine, revoked by Android) ends it, an error leaves it as it was. */
    fun afterStop(wasUp: Boolean, reason: String): Boolean =
        if (reason == MeshReason.PERSON || reason == MeshReason.IDLE || reason == MeshReason.REMOVED || reason == MeshReason.REVOKED) false else wasUp

    /**
     * What a restore does now. Nothing when the tunnel was not up, the phone is not a member or the tunnel runs already, and nothing while the T-Agent VPN is
     * coming back ([vpnComingBack]: its start brings the private network with it). With the T-Agent VPN on it starts beside it ([MeshWay.VPN]). A restore is not
     * the person's start, so it never replaces another VPN ([other]), whatever "Allow waking over another VPN" says. [consent] is asked only when no other VPN is on: Android's
     * VpnService.prepare, which answers that question, takes the VPN slot from another app when this app was allowed before.
     */
    fun decide(wasUp: Boolean, registered: Boolean, running: Boolean, helperInstalled: Boolean, other: OtherVpn, tooOften: Boolean, vpnComingBack: Boolean = false, consent: () -> Boolean): Decision = when {
        !wasUp || !registered || running || vpnComingBack -> Decision(Action.NOTHING)
        !helperInstalled -> Decision(Action.ASK, MeshReason.NO_HELPER)
        other == OtherVpn.TAGENT -> Decision(Action.START, way = MeshWay.VPN)
        VpnSlot.step(VpnPath.MESH_RESTORE, other, false) != SlotStep.PREPARE -> Decision(Action.ASK, OTHER_VPN)
        !consent() -> Decision(Action.ASK, NEEDS_CONSENT)
        tooOften -> Decision(Action.ASK, MeshReason.RESTORE_TOO_OFTEN)
        else -> Decision(Action.START)
    }

    /**
     * Whether a restore counts against the limit of [VpnRestore.MAX_RESTARTS] in [VpnRestore.RESTART_WINDOW_MS]: the ones that can repeat by themselves. An update or a
     * restart of the phone happens once.
     */
    fun counted(reason: Reason): Boolean = reason == Reason.RESTART || reason == Reason.APP

    /** Whether "Tap to turn the private network back on" is posted: once until the tunnel is up again, and once more after an update or a restart of the phone. */
    fun notifyNow(reason: Reason, askedAlready: Boolean): Boolean = !askedAlready || reason == Reason.UPDATE || reason == Reason.BOOT

    /** The state word the engine is told when a restore has to ask: the reason code goes with it only where the state does not say it already. */
    fun report(problem: String): Pair<MeshReport, String?> = when (problem) {
        NEEDS_CONSENT -> MeshReport.NEEDS_CONSENT to null
        OTHER_VPN -> MeshReport.BUSY_VPN to null
        VPN_ENDED -> MeshReport.STOPPED to MeshReason.REVOKED
        else -> MeshReport.ERROR to problem
    }
}
