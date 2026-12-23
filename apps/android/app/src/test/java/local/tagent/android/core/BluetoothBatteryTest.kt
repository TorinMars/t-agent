package local.tagent.android.core

import local.tagent.android.core.BluetoothBattery.Action
import local.tagent.android.core.BluetoothBattery.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BluetoothBatteryTest {
    /** One device's levels one after another: the actions, with the state carried on. */
    private fun run(levels: List<Int?>, threshold: Int = 20, start: State = State()): List<Action> {
        var state = start
        return levels.map { level -> BluetoothBattery.decide(state, level, threshold).also { state = it.state }.action }
    }

    @Test
    fun remindsAtTheThresholdAndOnceMoreAtTen() {
        assertEquals(listOf(Action.CLEAR, Action.REMIND, Action.UPDATE, Action.UPDATE, Action.REMIND, Action.UPDATE, Action.UPDATE), run(listOf(30, 20, 18, 11, 10, 9, 1)))
    }

    @Test
    fun theSecondStepFollowsTheThreshold() {
        assertEquals(10, BluetoothBattery.secondStep(30))
        assertEquals(10, BluetoothBattery.secondStep(20))
        assertEquals(5, BluetoothBattery.secondStep(10))
        assertEquals(listOf(Action.REMIND, Action.UPDATE, Action.REMIND), run(listOf(10, 6, 5), threshold = 10))
        assertEquals(listOf(Action.REMIND, Action.UPDATE, Action.REMIND), run(listOf(30, 11, 10), threshold = 30))
    }

    @Test
    fun aDeviceAlreadyUnderTheLastStepIsSaidOnce() {
        assertEquals(listOf(Action.REMIND, Action.UPDATE, Action.UPDATE), run(listOf(8, 15, 7)))
    }

    @Test
    fun chargedFivePointsAboveTheThresholdStartsAgain() {
        // 24 is above the threshold (the notification goes) but not yet charged: no second reminder for the same step.
        assertEquals(listOf(Action.REMIND, Action.CLEAR, Action.UPDATE, Action.CLEAR, Action.REMIND), run(listOf(20, 24, 20, 25, 20)))
    }

    @Test
    fun backAfterTenMinutesStartsAgain() {
        val away = BluetoothBattery.disconnected(State(reminded = 2), 1_000)
        assertEquals(away, BluetoothBattery.disconnected(away, 500_000))
        assertEquals(State(2, null), BluetoothBattery.connected(away, 1_000 + BluetoothBattery.AWAY_MILLIS - 1))
        assertEquals(State(0, null), BluetoothBattery.connected(away, 1_000 + BluetoothBattery.AWAY_MILLIS))
        assertEquals(State(1, null), BluetoothBattery.connected(State(1), 99))
    }

    @Test
    fun severalDevicesKeepTheirOwnState() {
        var buds = State()
        var speaker = State()
        fun buds(level: Int) = BluetoothBattery.decide(buds, level, 20).also { buds = it.state }.action
        fun speaker(level: Int) = BluetoothBattery.decide(speaker, level, 20).also { speaker = it.state }.action
        assertEquals(Action.REMIND, buds(15))
        assertEquals(Action.REMIND, speaker(20))
        assertEquals(Action.UPDATE, buds(14))
        assertEquals(Action.REMIND, speaker(10))
        assertEquals(Action.REMIND, buds(10))
    }

    @Test
    fun badAndUnknownLevelsSayNothing() {
        for (level in listOf(null, -1, -100, 101, 255)) assertEquals(BluetoothBattery.Decision(State(1), Action.NONE), BluetoothBattery.decide(State(1), level, 20))
        assertEquals(Action.REMIND, BluetoothBattery.decide(State(), 0, 20).action)
    }

    @Test
    fun theStoredStateAndThreshold() {
        for (state in listOf(State(), State(1), State(2, 123456789L))) assertEquals(state, State.decode(state.encode()))
        for (text in listOf(null, "", "x", "7,1")) assertEquals(State(), State.decode(text))
        assertEquals(listOf(30, 20, 10), BluetoothBattery.THRESHOLDS)
        assertEquals(20, BluetoothBattery.threshold(null))
        assertEquals(20, BluetoothBattery.threshold("25"))
        assertEquals(30, BluetoothBattery.threshold("30"))
    }

    @Test
    fun aFreshConnectionSettlesFirst() {
        assertEquals(5_000, BluetoothBattery.settleWait(10_000, 10_000))
        assertEquals(2_000, BluetoothBattery.settleWait(10_000, 13_000))
        assertEquals(0, BluetoothBattery.settleWait(10_000, 60_000))
        assertEquals("a clock set back waits no longer than the settling time", 5_000, BluetoothBattery.settleWait(10_000, 0))
    }

    @Test
    fun theLowestKnownPart() {
        assertEquals(30, BluetoothBattery.lowestKnown(listOf(80, null, 30, -1, 200)))
        assertNull(BluetoothBattery.lowestKnown(listOf(null, -1)))
        assertNull(BluetoothBattery.lowestKnown(emptyList()))
    }

    /** A report as the device sends it, split as Android's HeadsetStateMachine.generateArgs does. */
    private fun report(line: String, type: Int = BluetoothBattery.AT_SET): Int? {
        val (command, values) = line.removePrefix("AT").split('=', limit = 2)
        return BluetoothBattery.vendorLevel(command, type, values.split(',').map { it.toIntOrNull() ?: it })
    }

    @Test
    fun appleReports() {
        assertEquals(70, report("AT+IPHONEACCEV=1,1,6"))
        assertEquals(10, report("AT+IPHONEACCEV=2,1,0,2,1"))
        assertEquals(100, report("AT+IPHONEACCEV=2,2,0,1,9"))
        assertEquals("two batteries: the lower one", 30, report("AT+IPHONEACCEV=2,1,8,1,2"))
        assertNull(report("AT+IPHONEACCEV=1,2,1"))
        assertNull(report("AT+IPHONEACCEV=1,1,12"))
        assertNull(report("AT+IPHONEACCEV=2,1,6"))
        assertNull(report("AT+IPHONEACCEV=x,1,6"))
        assertNull(report("AT+IPHONEACCEV=1,1,6", type = 0))
    }

    @Test
    fun plantronicsReports() {
        assertEquals(50, report("AT+XEVENT=BATTERY,5,11,240,0"))
        assertEquals(0, report("AT+XEVENT=BATTERY,0,10,0,0"))
        assertEquals(100, report("AT+XEVENT=BATTERY,9,10,600,1"))
        assertNull(report("AT+XEVENT=BATTERY,10,10,600,1"))
        assertNull(report("AT+XEVENT=BATTERY,1,1,0,0"))
        assertNull(report("AT+XEVENT=BATTERY,5,11"))
        assertNull(report("AT+XEVENT=SENSOR,5,11,0,0"))
        assertNull(report("AT+ANDROID=1,2,3"))
        assertEquals(listOf(76, 85), BluetoothBattery.VENDOR_COMPANY_IDS)
    }
}
