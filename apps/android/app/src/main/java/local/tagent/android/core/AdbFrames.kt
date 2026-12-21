package local.tagent.android.core

// The binary frames between the main engine and this app for Remote ADB ("The wire" in docs/design/android-remote-adb.md). One WebSocket carries several
// streams, one per TCP connection of adb. A binary message is [type: 1 byte][stream id: 4 bytes, big endian][payload]. The Node twin is lib/remote-adb-frames.js.
// Pure Kotlin (no android.*): covered by AdbFramesTest.

/** Which adb port a stream goes to on this phone. */
enum class AdbKind(val code: Int) {
    CONNECT(0), PAIR(1);

    companion object {
        fun of(code: Int): AdbKind? = entries.firstOrNull { it.code == code }
    }
}

/** Why a stream was closed: a hint for the other side, never shown as text. */
object AdbReason {
    const val NORMAL = 0
    const val REFUSED = 1
    const val FAILED = 2
    const val BUSY = 3
    const val OFF = 4
}

sealed class AdbFrame {
    abstract val id: Long
    data class Open(override val id: Long, val kind: AdbKind) : AdbFrame()
    class Data(override val id: Long, val bytes: ByteArray) : AdbFrame()
    data class Credit(override val id: Long, val n: Long) : AdbFrame()
    data class Close(override val id: Long, val reason: Int) : AdbFrame()
}

object AdbFrames {
    const val OPEN = 1
    const val DATA = 2
    const val CREDIT = 3
    const val CLOSE = 4

    /** The largest data payload of one frame. */
    const val MAX_DATA = 16 * 1024

    /** The bytes a side may send on one stream before it needs credit. */
    const val WINDOW = 256 * 1024

    /** The most streams at once. */
    const val MAX_STREAMS = 16

    private const val HEADER = 5

    private fun head(type: Int, id: Long, payloadSize: Int): ByteArray {
        val out = ByteArray(HEADER + payloadSize)
        out[0] = type.toByte()
        out[1] = (id ushr 24).toByte()
        out[2] = (id ushr 16).toByte()
        out[3] = (id ushr 8).toByte()
        out[4] = id.toByte()
        return out
    }

    fun open(id: Long, kind: AdbKind): ByteArray = head(OPEN, id, 1).also { it[HEADER] = kind.code.toByte() }

    fun data(id: Long, bytes: ByteArray, from: Int = 0, length: Int = bytes.size - from): ByteArray =
        head(DATA, id, length).also { System.arraycopy(bytes, from, it, HEADER, length) }

    fun credit(id: Long, n: Long): ByteArray = head(CREDIT, id, 4).also {
        it[HEADER] = (n ushr 24).toByte(); it[HEADER + 1] = (n ushr 16).toByte(); it[HEADER + 2] = (n ushr 8).toByte(); it[HEADER + 3] = n.toByte()
    }

    fun close(id: Long, reason: Int = AdbReason.NORMAL): ByteArray = head(CLOSE, id, 1).also { it[HEADER] = reason.toByte() }

    /** The frame in [bytes], or null for anything malformed (too short, an unknown type, a payload the type does not allow). */
    fun decode(bytes: ByteArray): AdbFrame? {
        if (bytes.size < HEADER) return null
        val type = bytes[0].toInt() and 0xff
        val id = ((bytes[1].toLong() and 0xff) shl 24) or ((bytes[2].toLong() and 0xff) shl 16) or ((bytes[3].toLong() and 0xff) shl 8) or (bytes[4].toLong() and 0xff)
        val size = bytes.size - HEADER
        return when (type) {
            OPEN -> if (size == 1) AdbKind.of(bytes[HEADER].toInt() and 0xff)?.let { AdbFrame.Open(id, it) } else null
            DATA -> if (size in 1..MAX_DATA) AdbFrame.Data(id, bytes.copyOfRange(HEADER, bytes.size)) else null
            CREDIT -> if (size == 4) {
                val n = ((bytes[HEADER].toLong() and 0xff) shl 24) or ((bytes[HEADER + 1].toLong() and 0xff) shl 16) or ((bytes[HEADER + 2].toLong() and 0xff) shl 8) or (bytes[HEADER + 3].toLong() and 0xff)
                AdbFrame.Credit(id, n)
            } else null
            CLOSE -> if (size <= 1) AdbFrame.Close(id, if (size == 1) bytes[HEADER].toInt() and 0xff else AdbReason.NORMAL) else null
            else -> null
        }
    }
}
