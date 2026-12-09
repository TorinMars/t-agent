package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OngoingRowTest {
    private val speed = MihomoApi.Traffic(12 * 1024, 1258291, 0, 0)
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
        assertNull(OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.OFF, null))
        assertNull("a speed left over does not make a row", OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.OFF, speed))
    }

    @Test
    fun theConnectionAloneShowsItsStateWithTurnOff() {
        for (state in running) {
            for (traffic in listOf(null, speed)) {
                val row = OngoingRows.of(state, "T01", VpnPhase.OFF, traffic)
                assertEquals(OngoingRow(RowLine(titles.getValue(state), listOf("T01")), null, listOf(RowAction.TURN_OFF), RowTap.APP), row)
            }
        }
    }

    @Test
    fun theVpnAloneIsTAgentVpnWithItsStateAndTurnOffVpn() {
        fun row(text: RowLine) = OngoingRow(RowLine(RowLine.Kind.VPN_TITLE), text, listOf(RowAction.TURN_OFF_VPN), RowTap.VPN_SCREEN)
        assertEquals(row(RowLine(RowLine.Kind.VPN_STARTING)), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.STARTING, null))
        assertEquals("no speed while starting", row(RowLine(RowLine.Kind.VPN_STARTING)), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.STARTING, speed))
        assertEquals(row(RowLine(RowLine.Kind.VPN_ON)), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON, null))
        assertEquals(row(RowLine(RowLine.Kind.VPN_SPEED, listOf("12.0 KB/s", "1.2 MB/s"))), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON, speed))
        assertEquals(
            row(RowLine(RowLine.Kind.VPN_SPEED, listOf("0 B/s", "0 B/s"))),
            OngoingRows.of(NotifyConnection.OFF, "", VpnPhase.ON, MihomoApi.Traffic(0, 0, 5, 5)),
        )
    }

    @Test
    fun bothShareOneRowWithTheConnectionAsTitleAndTheVpnAsText() {
        for (state in running) {
            val title = RowLine(titles.getValue(state), listOf("T01"))
            val actions = listOf(RowAction.TURN_OFF_VPN, RowAction.NOTIFICATION_SETTINGS)
            assertEquals(OngoingRow(title, RowLine(RowLine.Kind.WITH_VPN_STARTING), actions, RowTap.APP), OngoingRows.of(state, "T01", VpnPhase.STARTING, speed))
            assertEquals(OngoingRow(title, RowLine(RowLine.Kind.WITH_VPN_ON), actions, RowTap.APP), OngoingRows.of(state, "T01", VpnPhase.ON, null))
            assertEquals(
                OngoingRow(title, RowLine(RowLine.Kind.WITH_VPN_SPEED, listOf("12.0 KB/s", "1.2 MB/s")), actions, RowTap.APP),
                OngoingRows.of(state, "T01", VpnPhase.ON, speed),
            )
        }
    }

    @Test
    fun theSameStatesGiveAnEqualRowSoNothingIsPostedTwice() {
        assertEquals(OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.ON, speed), OngoingRows.of(NotifyConnection.CONNECTED, "T01", VpnPhase.ON, MihomoApi.Traffic(12 * 1024, 1258291, 9, 9)))
        assertEquals("the totals are not shown", OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON, speed), OngoingRows.of(NotifyConnection.OFF, "T01", VpnPhase.ON, MihomoApi.Traffic(12 * 1024, 1258291, 1, 2)))
    }

    @Test
    fun aStartingServiceShowsAtLeastStartingAndKeepsAStateItHasAlready() {
        assertEquals(NotifyConnection.CONNECTING, OngoingRows.startingConnection(NotifyConnection.OFF))
        for (state in running) assertEquals(state, OngoingRows.startingConnection(state))
        assertEquals(VpnPhase.STARTING, OngoingRows.startingVpn(VpnPhase.OFF))
        assertEquals(VpnPhase.STARTING, OngoingRows.startingVpn(VpnPhase.STARTING))
        assertEquals(VpnPhase.ON, OngoingRows.startingVpn(VpnPhase.ON))
    }
}
