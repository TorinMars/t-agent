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
        assertEquals("""{"type":"ports","v":1,"connect_port":41000,"pair_port":null,"mode":"wireless"}""", AdbRemote.portsMessage("ports", AdbPorts.Snapshot(41000, null)))
        // In TCP mode the connect stream goes to the TCP port, so an engine that knows no modes still works.
        assertEquals("""{"type":"hello","v":1,"connect_port":5555,"pair_port":null,"mode":"tcp"}""", AdbRemote.portsMessage("hello", AdbPorts.Snapshot(null, null, 5555)))
        assertEquals("""{"type":"ports","v":1,"connect_port":null,"pair_port":null,"mode":"none"}""", AdbRemote.portsMessage("ports", AdbPorts.Snapshot(null, null)))
        assertEquals(AdbRemote.EngineState(15555, 15556, 0, 5600), AdbRemote.parseState("""{"type":"state","connect_port":15555,"pair_port":15556,"connections":0,"tcp_port":5600}"""))
        assertEquals(5555, AdbRemote.parseHelloTcpPort("""{"type":"hello","v":1,"window":262144,"host":"127.0.0.1","tcp_port":5555}"""))
        assertNull("an engine of 2.276.0 says no port", AdbRemote.parseHelloTcpPort("""{"type":"hello","v":1,"window":262144,"host":"127.0.0.1"}"""))
        assertNull(AdbRemote.parseHelloTcpPort("""{"type":"hello","tcp_port":80}"""))
        assertNull(AdbRemote.parseHelloTcpPort("""{"type":"state","tcp_port":5555}"""))
    }

    @Test
    fun theModeAndThePortAConnectStreamIsDialledTo() {
        val ports = AdbPorts()
        assertEquals("nothing found", AdbMode.NONE, ports.snapshot().mode)
        assertNull(ports.snapshot().of(AdbKind.CONNECT))
        // TLS only (Wireless debugging).
        ports.found(AdbKind.CONNECT, "adb-a", 41000, local = true)
        ports.found(AdbKind.PAIR, "adb-a-pair", 42000, local = true)
        assertEquals(AdbMode.WIRELESS, ports.snapshot().mode)
        assertEquals(41000, ports.snapshot().of(AdbKind.CONNECT))
        assertEquals(42000, ports.snapshot().of(AdbKind.PAIR))
        // Both: TCP mode wins for connect, pairing stays TLS.
        assertTrue(ports.setTcp(5555))
        assertFalse("the same again changes nothing", ports.setTcp(5555))
        assertEquals(AdbMode.TCP, ports.snapshot().mode)
        assertEquals(5555, ports.snapshot().of(AdbKind.CONNECT))
        assertEquals(42000, ports.snapshot().of(AdbKind.PAIR))
        // TCP only: the TLS service is gone (Wi-Fi off).
        ports.lost(AdbKind.CONNECT, "adb-a")
        ports.lost(AdbKind.PAIR, "adb-a-pair")
        assertEquals(AdbMode.TCP, ports.snapshot().mode)
        assertEquals(5555, ports.snapshot().of(AdbKind.CONNECT))
        assertNull(ports.snapshot().of(AdbKind.PAIR))
        // The port changes (the engine's setting), then closes (a restart of the phone).
        assertTrue(ports.setTcp(5600))
        assertEquals(5600, ports.snapshot().of(AdbKind.CONNECT))
        assertTrue(ports.setTcp(null))
        assertEquals(AdbMode.NONE, ports.snapshot().mode)
        assertFalse(ports.setTcp(null))
        assertFalse("not a port", ports.setTcp(70000))
        // Discovery stopping forgets the TCP port too.
        ports.setTcp(5555)
        assertTrue(ports.clear())
        assertEquals(AdbPorts.Snapshot(null, null), ports.snapshot())
    }

    @Test
    fun theProbeIntervalAndThePhaseInTcpMode() {
        assertEquals(30_000L, AdbRemote.tcpCheckMs(AdbMode.NONE))
        assertEquals(300_000L, AdbRemote.tcpCheckMs(AdbMode.TCP))
        assertEquals(300_000L, AdbRemote.tcpCheckMs(AdbMode.WIRELESS))
        val tcp = AdbPorts.Snapshot(null, null, 5555)
        assertEquals("a TCP-mode port is enough: no Wireless debugging needed", AdbPhase.CONNECTED, AdbRemote.phase(true, tcp, true))
        assertEquals(AdbPhase.CONNECTING, AdbRemote.phase(true, tcp, false))
    }
}
