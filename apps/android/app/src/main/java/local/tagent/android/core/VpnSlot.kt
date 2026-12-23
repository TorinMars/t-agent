package local.tagent.android.core

/**
 * Android's one VPN slot ("The slot" in docs/design/android-vpn-coming-back.md). `VpnService.prepare` is not a question: for an app that was allowed before it takes the
 * slot from the VPN that is on, at once. So every path that may start one of the app's two VPNs looks for another VPN first and calls prepare() only when
 * [step] says [SlotStep.PREPARE]. Covered by VpnSlotTest.
 */
enum class VpnPath {
    /** The engine's remote wake of the private network. */
    MESH_WAKE,
    /** The person turns the private network on: the switch, the notification's tap. */
    MESH_SWITCH,
    /** The private network coming back by itself. */
    MESH_RESTORE,
    /** The person turns the VPN on: the switch, the tile, the notification's tap. */
    VPN_SWITCH,
    /** The VPN coming back by itself. */
    VPN_RESTORE,
}

enum class SlotStep {
    /** Go on: prepare() may be called. */
    PREPARE,
    /** Ask the person "Replace the VPN that is on?" first. */
    ASK_PERSON,
    /** Leave the VPN that is on alone; prepare() is not called. */
    LEAVE,
}

object VpnSlot {
    /**
     * [other] is the VPN that is on (another app's, or the app's own other one). [allowed]: for a wake the setting "Allow waking over another VPN", for the person
     * that they said "Replace"; a restore has no such permission. The app's own two VPNs keep their rule: the person turning the VPN on replaces the private
     * network without a question.
     */
    fun step(path: VpnPath, other: OtherVpn, allowed: Boolean): SlotStep = when {
        other == OtherVpn.NONE -> SlotStep.PREPARE
        path == VpnPath.MESH_RESTORE || path == VpnPath.VPN_RESTORE -> SlotStep.LEAVE
        path == VpnPath.VPN_SWITCH && other == OtherVpn.TAGENT -> SlotStep.PREPARE
        allowed -> SlotStep.PREPARE
        path == VpnPath.MESH_WAKE -> SlotStep.LEAVE
        else -> SlotStep.ASK_PERSON
    }
}
