package local.tagent.android.core

import local.tagent.android.core.BluetoothDevices.Connected
import local.tagent.android.core.BluetoothDevices.Paired
import local.tagent.android.core.BluetoothDevices.PairedHeading
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BluetoothDevicesTest {
    @Test
    fun aDeviceShowsInOneGroupOnly() {
        val buds = Connected("a", "Buds", 80)
        val lists = BluetoothDevices.lists(listOf(buds), listOf(Paired("a", "Buds", true), Paired("b", "Watch", true), Paired("c", "Car", false)))
        assertEquals(listOf(buds, Connected("b", "Watch", null)), lists.connected)
        assertEquals(listOf(Paired("c", "Car", false)), lists.paired)
        assertEquals(PairedHeading.NOT_CONNECTED, lists.heading)
        assertTrue(lists.levelCaption)
    }

    @Test
    fun theLevelCaptionNeedsADeviceWithoutALevel() {
        assertFalse(BluetoothDevices.lists(listOf(Connected("a", "Buds", 80)), emptyList()).levelCaption)
        assertFalse(BluetoothDevices.lists(emptyList(), listOf(Paired("b", "Watch", false))).levelCaption)
    }

    @Test
    fun withoutAnAnswerTheGroupIsJustPaired() {
        val lists = BluetoothDevices.lists(listOf(Connected("a", "Buds", 80)), listOf(Paired("a", "Buds", null), Paired("b", "Watch", null)))
        assertEquals(PairedHeading.UNTOLD, lists.heading)
        assertEquals(listOf(Paired("b", "Watch", null)), lists.paired)
        assertEquals(listOf(Connected("a", "Buds", 80)), lists.connected)
    }

    @Test
    fun onlyAnAnswerOfNotConnectedRemovesADevice() {
        val answers = mapOf("gone" to false, "there" to true, "gatt" to false)
        assertEquals(listOf("gone"), BluetoothDevices.gone(listOf("gone", "there", "unknown", "gatt"), setOf("gatt")) { answers[it] })
    }
}
