package local.tagent.android.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class AdbForwardTest {
    private class Wire : AdbWire {
        val sent = ArrayList<AdbFrame>()
        var ok = true
        @Synchronized override fun sendBinary(bytes: ByteArray): Boolean {
            if (!ok) return false
            AdbFrames.decode(bytes)?.let { sent.add(it) }
            return true
        }
        @Synchronized fun frames(): List<AdbFrame> = sent.toList()
    }

    private class Local(val events: AdbLocalEvents) : AdbLocalConn {
        val written = ArrayList<ByteArray>()
        var closed = false
        var holdDone = false
        val dones = ArrayList<() -> Unit>()
        override fun write(bytes: ByteArray, done: () -> Unit) {
            written.add(bytes)
            if (holdDone) dones.add(done) else done()
        }
        override fun close() { closed = true }
    }

    private class Setup(var connect: Int? = 41000, var pair: Int? = null) {
        val wire = Wire()
        val locals = ArrayList<Local>()
        val dialed = ArrayList<Int>()
        var refuse = false
        val forward = AdbForward(wire, { port, events ->
            dialed.add(port)
            if (refuse) null else Local(events).also { locals.add(it) }
        }, { kind -> if (kind == AdbKind.CONNECT) connect else pair }, { job -> job() })
    }

    @Test
    fun anOpenDialsThePhonesPortAndCopiesBytesBothWays() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        assertEquals(listOf(41000), s.dialed)
        assertEquals(1, s.forward.count)
        s.forward.onMessage(AdbFrames.data(1, byteArrayOf(9, 8, 7)))
        assertArrayEquals(byteArrayOf(9, 8, 7), s.locals[0].written[0])
        // From the daemon back to the engine.
        s.locals[0].events.onData(byteArrayOf(1, 2, 3, 4, 5), 3)
        val data = s.wire.frames().single() as AdbFrame.Data
        assertEquals(1L, data.id)
        assertArrayEquals(byteArrayOf(1, 2, 3), data.bytes)
        // The daemon closes: the engine is told and the stream is gone.
        s.locals[0].events.onEnd(false)
        assertEquals(AdbFrame.Close(1, AdbReason.NORMAL), s.wire.frames().last())
        assertEquals(0, s.forward.count)
        assertTrue(s.locals[0].closed)
    }

    @Test
    fun aKindWithoutAPortIsRefusedAtOnce() {
        val s = Setup(connect = 41000, pair = null)
        s.forward.onMessage(AdbFrames.open(2, AdbKind.PAIR))
        assertEquals(AdbFrame.Close(2, AdbReason.REFUSED), s.wire.frames().single())
        assertTrue(s.dialed.isEmpty())
        assertEquals(0, s.forward.count)
    }

    @Test
    fun aRefusedConnectionClosesTheStream() {
        val s = Setup()
        s.refuse = true
        s.forward.onMessage(AdbFrames.open(3, AdbKind.CONNECT))
        assertEquals(AdbFrame.Close(3, AdbReason.REFUSED), s.wire.frames().single())
        assertEquals(0, s.forward.count)
    }

    @Test
    fun theEngineClosingEndsTheLocalConnectionWithoutAnAnswer() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        s.forward.onMessage(AdbFrames.close(1))
        assertTrue(s.locals[0].closed)
        assertTrue(s.wire.frames().isEmpty())
        assertEquals(0, s.forward.count)
        // A late frame of a stream that is gone is ignored.
        s.forward.onMessage(AdbFrames.data(1, byteArrayOf(1)))
        assertTrue(s.locals[0].written.isEmpty())
    }

    @Test
    fun creditIsGrantedBackAsTheLocalSideTakesTheBytes() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        val piece = ByteArray(AdbFrames.MAX_DATA)
        repeat(4) { s.forward.onMessage(AdbFrames.data(1, piece)) } // 64 KiB: a quarter of the window
        val credit = s.wire.frames().filterIsInstance<AdbFrame.Credit>()
        assertEquals(listOf(4L * AdbFrames.MAX_DATA), credit.map { it.n })
    }

    @Test
    fun moreThanTheWindowEndsTheStream() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        s.locals[0].holdDone = true // the daemon takes nothing, so no credit comes back
        val piece = ByteArray(AdbFrames.MAX_DATA)
        repeat(AdbFrames.WINDOW / AdbFrames.MAX_DATA + 1) { s.forward.onMessage(AdbFrames.data(1, piece)) }
        assertEquals(AdbFrame.Close(1, AdbReason.FAILED), s.wire.frames().last())
        assertEquals(0, s.forward.count)
    }

    @Test
    fun theDaemonsBytesWaitForCredit() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        val big = ByteArray(AdbFrames.WINDOW + 1000)
        val done = CountDownLatch(1)
        val reader = Thread { s.locals[0].events.onData(big, big.size); done.countDown() }
        reader.start()
        // The window goes out in frames of at most 16 KiB, then the reader waits.
        Thread.sleep(150)
        val before = s.wire.frames().filterIsInstance<AdbFrame.Data>()
        assertEquals(AdbFrames.WINDOW, before.sumOf { it.bytes.size })
        assertTrue(before.all { it.bytes.size <= AdbFrames.MAX_DATA })
        assertEquals(1, done.count)
        s.forward.onMessage(AdbFrames.credit(1, 1000))
        assertTrue(done.await(2, TimeUnit.SECONDS))
        assertEquals(AdbFrames.WINDOW + 1000, s.wire.frames().filterIsInstance<AdbFrame.Data>().sumOf { it.bytes.size })
    }

    @Test
    fun aPortThatChangesEndsOnlyItsStreams() {
        val s = Setup(connect = 41000, pair = 42000)
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        s.forward.onMessage(AdbFrames.open(2, AdbKind.PAIR))
        s.forward.portsChanged(setOf(AdbKind.PAIR))
        assertEquals(AdbFrame.Close(2, AdbReason.OFF), s.wire.frames().single())
        assertEquals(1, s.forward.count)
    }

    @Test
    fun closeAllEndsEverythingSilently() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        s.forward.onMessage(AdbFrames.open(2, AdbKind.CONNECT))
        s.forward.closeAll()
        assertTrue(s.locals.all { it.closed })
        assertEquals(0, s.forward.count)
        assertTrue(s.wire.frames().isEmpty())
    }

    @Test
    fun tooManyStreamsAndADuplicateIdAreRefused() {
        val s = Setup()
        for (id in 1..AdbFrames.MAX_STREAMS) s.forward.onMessage(AdbFrames.open(id.toLong(), AdbKind.CONNECT))
        assertEquals(AdbFrames.MAX_STREAMS, s.forward.count)
        s.forward.onMessage(AdbFrames.open(99, AdbKind.CONNECT))
        assertEquals(AdbFrame.Close(99, AdbReason.BUSY), s.wire.frames().last())
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        assertEquals(AdbFrame.Close(1, AdbReason.FAILED), s.wire.frames().last())
        assertEquals(AdbFrames.MAX_STREAMS, s.forward.count)
    }

    @Test
    fun aBrokenWireEndsTheStream() {
        val s = Setup()
        s.forward.onMessage(AdbFrames.open(1, AdbKind.CONNECT))
        s.wire.ok = false
        s.locals[0].events.onData(byteArrayOf(1), 1)
        assertEquals(0, s.forward.count)
        assertNull(s.wire.frames().lastOrNull())
    }

    @Test
    fun garbageIsIgnored() {
        val s = Setup()
        s.forward.onMessage(byteArrayOf(1, 2))
        s.forward.onMessage(ByteArray(0))
        assertEquals(0, s.forward.count)
    }
}
