package local.tagent.android.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdbFramesTest {
    @Test
    fun everyFrameKindSurvivesTheRoundTrip() {
        assertEquals(AdbFrame.Open(7, AdbKind.PAIR), AdbFrames.decode(AdbFrames.open(7, AdbKind.PAIR)))
        assertEquals(AdbFrame.Credit(0xfffffff0L, 123456), AdbFrames.decode(AdbFrames.credit(0xfffffff0L, 123456)))
        assertEquals(AdbFrame.Close(9, AdbReason.REFUSED), AdbFrames.decode(AdbFrames.close(9, AdbReason.REFUSED)))
        val data = AdbFrames.decode(AdbFrames.data(3, byteArrayOf(1, 2, 3, 4), 1, 2)) as AdbFrame.Data
        assertEquals(3L, data.id)
        assertArrayEquals(byteArrayOf(2, 3), data.bytes)
    }

    @Test
    fun theLayoutIsTheOneTheEngineWrites() {
        // The same bytes as lib/remote-adb-frames.js: type, the id as 4 bytes big endian, the payload.
        assertArrayEquals(byteArrayOf(1, 0, 0, 1, 2, 0), AdbFrames.open(258, AdbKind.CONNECT))
        assertArrayEquals(byteArrayOf(3, 0, 0, 0, 5, 0, 0, 1, 0), AdbFrames.credit(5, 256))
        assertArrayEquals(byteArrayOf(4, 0, 0, 0, 1, 0), AdbFrames.close(1))
    }

    @Test
    fun malformedFramesAreNull() {
        assertNull(AdbFrames.decode(ByteArray(0)))
        assertNull(AdbFrames.decode(byteArrayOf(2, 0, 0, 0)))
        assertNull(AdbFrames.decode(byteArrayOf(9, 0, 0, 0, 1, 0)))
        assertNull(AdbFrames.decode(byteArrayOf(1, 0, 0, 0, 1, 7))) // an unknown kind
        assertNull(AdbFrames.decode(byteArrayOf(2, 0, 0, 0, 1))) // data without bytes
        assertNull(AdbFrames.decode(byteArrayOf(3, 0, 0, 0, 1, 0, 0))) // a short credit
        assertNull(AdbFrames.decode(ByteArray(5 + AdbFrames.MAX_DATA + 1).also { it[0] = 2 }))
        assertTrue(AdbFrames.decode(ByteArray(5 + AdbFrames.MAX_DATA).also { it[0] = 2 }) is AdbFrame.Data)
    }
}
