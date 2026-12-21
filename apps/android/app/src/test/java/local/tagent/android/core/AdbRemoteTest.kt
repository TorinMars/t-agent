package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdbRemoteTest {
    @Test
    fun portsOfThisPhoneOnlyAndTheNewestWins() {
        val ports = AdbPorts()
        assertFalse("another phone on the network", ports.found(AdbKind.CONNECT, "adb-other", 40000, local = false))
        assertEquals(AdbPorts.Snapshot(null, null), ports.snapshot())
        assertTrue(ports.found(AdbKind.CONNECT, "adb-a", 41000, local = true))
        assertFalse("the same again changes nothing", ports.found(AdbKind.CONNECT, "adb-a", 41000, local = true))
        assertTrue(ports.found(AdbKind.PAIR, "adb-a-pair", 42000, local = true))
        assertEquals(AdbPorts.Snapshot(41000, 42000), ports.snapshot())
        // The daemon restarted: the new port is announced before the old service is gone.
        assertTrue(ports.found(AdbKind.CONNECT, "adb-b", 43000, local = true))
        assertEquals(43000, ports.snapshot().connect)
        assertTrue(ports.lost(AdbKind.CONNECT, "adb-b"))
        assertEquals(41000, ports.snapshot().connect)
        assertTrue(ports.lost(AdbKind.PAIR, "adb-a-pair"))
        assertNull(ports.snapshot().pair)
        assertFalse(ports.lost(AdbKind.PAIR, "never-seen"))
        assertTrue(ports.clear())
        assertEquals(AdbPorts.Snapshot(null, null), ports.snapshot())
        assertFalse(ports.found(AdbKind.CONNECT, "bad", 0, local = true))
    }

    @Test
    fun autoOffChoices() {
        assertEquals(AdbAutoOff.HOUR1, AdbAutoOff.of(null))
        assertEquals(AdbAutoOff.HOUR1, AdbAutoOff.of("nonsense"))
        assertEquals(AdbAutoOff.NEVER, AdbAutoOff.of("never"))
        assertEquals(1_000_000L + 30 * 60_000, AdbRemote.offAt(1_000_000, AdbAutoOff.MIN30))
        assertEquals(1_000_000L + 4 * 3_600_000, AdbRemote.offAt(1_000_000, AdbAutoOff.HOUR4))
        assertNull(AdbRemote.offAt(1_000_000, AdbAutoOff.NEVER))
    }

    @Test
    fun retryWaitGrowsToThirtySeconds() {
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L, 16000L, 30000L, 30000L), (0..6).map { AdbRemote.retryMs(it) })
        assertEquals(1250L, AdbRemote.retryMs(0, 1.0))
        assertEquals(1000L, AdbRemote.retryMs(0, -5.0))
    }

    @Test
    fun theScreensPhase() {
        val none = AdbPorts.Snapshot(null, null)
        val found = AdbPorts.Snapshot(41000, null)
        assertEquals(AdbPhase.OFF, AdbRemote.phase(false, found, true))
        assertEquals(AdbPhase.NO_DEBUGGING, AdbRemote.phase(true, none, true))
        assertEquals(AdbPhase.CONNECTING, AdbRemote.phase(true, found, false))
        assertEquals(AdbPhase.CONNECTED, AdbRemote.phase(true, found, true))
    }

    @Test
    fun commandsNameTheEnginesPorts() {
        val both = AdbRemote.commands("127.0.0.1", 15556, 15555)
        assertEquals("adb pair 127.0.0.1:15556 <code>", both.pair)
        assertEquals("adb connect 127.0.0.1:15555", both.connect)
        val none = AdbRemote.commands("127.0.0.1", null, null)
        assertNull(none.pair)
        assertNull(none.connect)
    }

    @Test
    fun theEnginesStateAndThePortsMessage() {
        assertEquals(AdbRemote.EngineState(15555, 15556, 2), AdbRemote.parseState("""{"type":"state","connect_port":15555,"pair_port":15556,"connections":2}"""))
        assertEquals(AdbRemote.EngineState(null, null, 0), AdbRemote.parseState("""{"type":"state","connect_port":null}"""))
        assertNull(AdbRemote.parseState("""{"type":"hello"}"""))
        assertNull(AdbRemote.parseState("not json"))
        assertNull(AdbRemote.parseState("[1]"))
        assertEquals("""{"type":"ports","v":1,"connect_port":41000,"pair_port":null}""", AdbRemote.portsMessage("ports", AdbPorts.Snapshot(41000, null)))
    }
}
