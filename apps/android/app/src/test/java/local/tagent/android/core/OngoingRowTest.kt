package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OngoingRowTest {
    private val running = NotifyConnection.values().filter { it != NotifyConnection.OFF }
    private val titles = mapOf(
        NotifyConnection.CONNECTING to RowLine.Kind.CONNECTING,
        NotifyConnection.CONNECTED to RowLine.Kind.CONNECTED,
        NotifyConnection.UNREACHABLE to RowLine.Kind.UNREACHABLE,
        NotifyConnection.ENGINE_TOO_OLD to RowLine.Kind.TOO_OLD,
        NotifyConnection.MAIN_ENGINE_ONLY to RowLine.Kind.MAIN_ENGINE_ONLY,
    )

    @Test
    fun noRowWhileNeitherRuns() {
        assertNull(OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.OFF))
    }

    @Test
    fun theConnectionAloneShowsItsStateWithTurnOff() {
        for (state in running) {
            val row = OngoingRows.of(state, "T01", VpnPhase.OFF)
            assertEquals(OngoingRow(RowLine(titles.getValue(state), listOf("T01")), null, listOf(RowAction.TURN_OFF), RowTap.APP), row)
        }
    }

    @Test
    fun theVpnAloneIsTAgentVpnWithItsStateAndTurnOffVpn() {
        fun row(text: RowLine) = OngoingRow(RowLine(RowLine.Kind.VPN_TITLE), text, listOf(RowAction.TURN_OFF_VPN), RowTap.VPN_SCREEN)
        assertEquals(row(RowLine(RowLine.Kind.VPN_STARTING)), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.STARTING))
        assertEquals(row(RowLine(RowLine.Kind.VPN_ON)), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON))
    }

    @Test
    fun bothShareOneRowWithTheConnectionAsTitleAndTheVpnAsText() {
        for (state in running) {
            val title = RowLine(titles.getValue(state), listOf("T01"))
            val actions = listOf(RowAction.TURN_OFF_VPN, RowAction.NOTIFICATION_SETTINGS)
            assertEquals(OngoingRow(title, RowLine(RowLine.Kind.WITH_VPN_STARTING), actions, RowTap.APP), OngoingRows.of(state, "T01", VpnPhase.STARTING))
            assertEquals(OngoingRow(title, RowLine(RowLine.Kind.WITH_VPN_ON), actions, RowTap.APP), OngoingRows.of(state, "T01", VpnPhase.ON))
        }
    }

    @Test
    fun theRowHasNoSpeedSoItChangesOnlyWithAState() {
        // No line of the row takes an argument but the engine's name: nothing in it can change every second.
        for (state in NotifyConnection.values()) {
            for (phase in VpnPhase.values()) {
                val row = OngoingRows.of(state, "T01", phase) ?: continue
                assertTrue(row.title.args.all { it == "T01" })
                assertTrue(row.text?.args.isNullOrEmpty())
                assertEquals(row, OngoingRows.of(state, "T01", phase))
            }
        }
        assertFalse(RowLine.Kind.values().any { it.name.contains("SPEED") })
    }

    @Test
    fun whatIsPostedShownHiddenOrGone() {
        val row = OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.ON)
        val other = OngoingRows.of(NotifyConnection.UNREACHABLE, "T01", VpnPhase.ON)
        assertEquals(RowPost.NOTIFY, OngoingRows.post(row, null, channelBlocked = false))
        assertEquals(RowPost.NOTIFY, OngoingRows.post(other, row, channelBlocked = false))
        assertEquals("the same row is not posted twice", RowPost.NONE, OngoingRows.post(row, row, channelBlocked = false))
        // Hidden by the person: nothing is posted for a change of state (only the services' own startForeground, which Android requires).
        assertEquals(RowPost.LEAVE_OUT, OngoingRows.post(other, row, channelBlocked = true))
        assertEquals(RowPost.LEAVE_OUT, OngoingRows.post(row, null, channelBlocked = true))
        // Nothing runs: the row is removed, hidden or not.
        assertEquals(RowPost.CANCEL, OngoingRows.post(null, row, channelBlocked = false))
        assertEquals(RowPost.CANCEL, OngoingRows.post(null, null, channelBlocked = true))
    }

    @Test
    fun aStateNoticeIsShownOnceWhenTheStateBeginsAndClearedWhenItEnds() {
        // The VPN stopped with an error, then retried and failed again, then came back: one notice, then cleared.
        val states = listOf(false, true, true, true, false, false, true)
        val changes = states.zipWithNext { was, now -> StateNotices.change(was, now) }
        assertEquals(
            listOf(StateNotices.Change.SHOW, StateNotices.Change.NONE, StateNotices.Change.NONE, StateNotices.Change.CLEAR, StateNotices.Change.NONE, StateNotices.Change.SHOW),
            changes,
        )
    }

    @Test
    fun aStartingServiceShowsAtLeastStartingAndKeepsAStateItHasAlready() {
        assertEquals(NotifyConnection.CONNECTING, OngoingRows.startingConnection(NotifyConnection.OFF))
        for (state in running) assertEquals(state, OngoingRows.startingConnection(state))
        assertEquals(VpnPhase.STARTING, OngoingRows.startingVpn(VpnPhase.OFF))
        assertEquals(VpnPhase.STARTING, OngoingRows.startingVpn(VpnPhase.STARTING))
        assertEquals(VpnPhase.ON, OngoingRows.startingVpn(VpnPhase.ON))
    }

    @Test
    fun remoteAdbAloneIsItsOwnRowAndAddsAButtonToTheOthers() {
        val alone = OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.OFF, adb = true)
        assertEquals(OngoingRow(RowLine(RowLine.Kind.ADB_TITLE), RowLine(RowLine.Kind.ADB_ON), listOf(RowAction.TURN_OFF_ADB), RowTap.ADB_SCREEN), alone)
        // Next to the connection: its title stays, the text says Remote ADB is on, the button is added.
        val withConnection = OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.OFF, adb = true)!!
        assertEquals(RowLine(RowLine.Kind.CONNECTED, listOf("T01")), withConnection.title)
        assertEquals(RowLine(RowLine.Kind.WITH_ADB_ON), withConnection.text)
        assertEquals(listOf(RowAction.TURN_OFF, RowAction.TURN_OFF_ADB), withConnection.actions)
        assertEquals(RowTap.APP, withConnection.tap)
        // Next to the VPN the VPN keeps the text and the screen it opens.
        val withVpn = OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON, adb = true)!!
        assertEquals(RowLine(RowLine.Kind.VPN_ON), withVpn.text)
        assertEquals(listOf(RowAction.TURN_OFF_VPN, RowAction.TURN_OFF_ADB), withVpn.actions)
        assertEquals(RowTap.VPN_SCREEN, withVpn.tap)
        // Without it nothing changes.
        assertEquals(OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.ON), OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.ON, adb = false))
        assertNull(OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.OFF, adb = false))
    }
}
