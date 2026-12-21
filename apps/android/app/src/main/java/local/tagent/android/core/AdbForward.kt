package local.tagent.android.core

// The streams of Remote ADB on the phone ("The phone's side" in docs/design/android-remote-adb.md): the engine opens a stream for each TCP connection of adb, this
// class dials 127.0.0.1:<the adb daemon's port> for it and copies the bytes both ways, with the credit of lib/remote-adb-frames.js (a side sends at most one window
// before the other has dealt with it). The sockets and the WebSocket are behind small interfaces, so this logic runs in unit tests (AdbForwardTest). The bytes of a
// stream are never logged.

/** Sends a binary message on the WebSocket; false when it cannot (the connection is gone). */
fun interface AdbWire {
    fun sendBinary(bytes: ByteArray): Boolean
}

/** What a local connection to the adb daemon tells: bytes it read, and its end. Called on the connection's own reader thread. */
interface AdbLocalEvents {
    fun onData(bytes: ByteArray, length: Int)
    fun onEnd(failed: Boolean)
}

/** A connection to the adb daemon. [write] queues the bytes in order and calls [done] once they are written (or dropped). */
interface AdbLocalConn {
    fun write(bytes: ByteArray, done: () -> Unit)
    fun close()
}

/** Connects to 127.0.0.1:[port] (it blocks) and starts reading into [events]; null when the connection is refused. */
fun interface AdbDialer {
    fun dial(port: Int, events: AdbLocalEvents): AdbLocalConn?
}

class AdbForward(
    private val wire: AdbWire,
    private val dialer: AdbDialer,
    /** The adb daemon's port of this kind on this phone now, or null when there is none (Wireless debugging off, no pairing dialog). */
    private val portOf: (AdbKind) -> Int?,
    /** Runs a blocking job off the reader's thread (the dial). */
    private val async: (() -> Unit) -> Unit,
) {
    private class Stream(val id: Long, val kind: AdbKind) {
        var conn: AdbLocalConn? = null
        val pending = ArrayList<ByteArray>()
        var sendCredit: Long = AdbFrames.WINDOW.toLong()
        var received: Long = 0
        var owed: Long = 0
        var closed = false
    }

    private val lock = Object()
    private val streams = HashMap<Long, Stream>()

    /** Called when the number of streams changes (the screen shows it); may be called on any thread. */
    @Volatile var onCount: ((Int) -> Unit)? = null

    val count: Int get() = synchronized(lock) { streams.size }

    private fun changed() { onCount?.invoke(count) }

    /** A binary message of the engine. Anything malformed ends nothing but itself. */
    fun onMessage(bytes: ByteArray) {
        val frame = AdbFrames.decode(bytes) ?: return
        when (frame) {
            is AdbFrame.Open -> open(frame)
            is AdbFrame.Data -> data(frame)
            is AdbFrame.Credit -> synchronized(lock) {
                val stream = streams[frame.id] ?: return
                stream.sendCredit = minOf(AdbFrames.WINDOW.toLong(), stream.sendCredit + frame.n)
                lock.notifyAll()
            }
            is AdbFrame.Close -> end(frame.id, tell = false, reason = frame.reason)
        }
    }

    private fun open(frame: AdbFrame.Open) {
        val port = portOf(frame.kind)
        val stream = Stream(frame.id, frame.kind)
        val refuse: Int? = synchronized(lock) {
            when {
                streams.containsKey(frame.id) -> AdbReason.FAILED
                streams.size >= AdbFrames.MAX_STREAMS -> AdbReason.BUSY
                port == null -> AdbReason.REFUSED
                else -> { streams[frame.id] = stream; null }
            }
        }
        if (refuse != null) {
            wire.sendBinary(AdbFrames.close(frame.id, refuse))
            return
        }
        changed()
        async {
            val events = object : AdbLocalEvents {
                override fun onData(bytes: ByteArray, length: Int) = fromLocal(stream, bytes, length)
                override fun onEnd(failed: Boolean) { end(stream.id, tell = true, reason = if (failed) AdbReason.FAILED else AdbReason.NORMAL, only = stream) }
            }
            val conn = try { dialer.dial(port!!, events) } catch (e: Exception) { null }
            val flush: List<ByteArray>?
            synchronized(lock) {
                if (stream.closed) { conn?.close(); return@async }
                if (conn == null) { flush = null } else { stream.conn = conn; flush = stream.pending.toList(); stream.pending.clear() }
            }
            if (conn == null) { end(stream.id, tell = true, reason = AdbReason.REFUSED, only = stream); return@async }
            for (piece in flush!!) writeLocal(stream, conn, piece)
        }
    }

    private fun data(frame: AdbFrame.Data) {
        val stream: Stream
        val conn: AdbLocalConn?
        synchronized(lock) {
            stream = streams[frame.id] ?: return
            stream.received += frame.bytes.size
            if (stream.received > AdbFrames.WINDOW) { conn = null } // more than the credit allowed
            else { conn = stream.conn; if (conn == null) { stream.pending.add(frame.bytes); return } }
        }
        if (conn == null) { end(frame.id, tell = true, reason = AdbReason.FAILED); return }
        writeLocal(stream, conn, frame.bytes)
    }

    private fun writeLocal(stream: Stream, conn: AdbLocalConn, bytes: ByteArray) {
        conn.write(bytes) {
            val grant: Long
            synchronized(lock) {
                stream.received -= bytes.size
                stream.owed += bytes.size
                if (stream.closed || stream.owed < AdbFrames.WINDOW / 4) return@write
                grant = stream.owed
                stream.owed = 0
            }
            wire.sendBinary(AdbFrames.credit(stream.id, grant))
        }
    }

    /** Bytes that came from the adb daemon: sent in frames, each waiting for credit (this blocks the connection's reader thread, which is the point). */
    private fun fromLocal(stream: Stream, bytes: ByteArray, length: Int) {
        var at = 0
        while (at < length) {
            val size: Int
            synchronized(lock) {
                while (stream.sendCredit <= 0 && !stream.closed) lock.wait()
                if (stream.closed) return
                size = minOf(length - at, AdbFrames.MAX_DATA, stream.sendCredit.toInt())
                stream.sendCredit -= size
            }
            if (!wire.sendBinary(AdbFrames.data(stream.id, bytes, at, size))) { end(stream.id, tell = false, reason = AdbReason.FAILED, only = stream); return }
            at += size
        }
    }

    private fun end(id: Long, tell: Boolean, reason: Int, only: Stream? = null) {
        val stream: Stream
        synchronized(lock) {
            stream = streams[id] ?: return
            if (only != null && only !== stream) return
            streams.remove(id)
            stream.closed = true
            lock.notifyAll()
        }
        try { stream.conn?.close() } catch (e: Exception) { /* closed already */ }
        if (tell) wire.sendBinary(AdbFrames.close(id, reason))
        changed()
    }

    /** The connection to the engine is gone (or the switch went off): every stream ends and nothing is sent. */
    fun closeAll() {
        val all: List<Stream>
        synchronized(lock) {
            all = streams.values.toList()
            streams.clear()
            all.forEach { it.closed = true }
            lock.notifyAll()
        }
        for (stream in all) try { stream.conn?.close() } catch (e: Exception) { /* closed already */ }
        if (all.isNotEmpty()) changed()
    }

    /** The adb daemon's port of a kind changed or went away: the streams of that kind end (the daemon they went to is gone). */
    fun portsChanged(kinds: Set<AdbKind>) {
        val ids = synchronized(lock) { streams.values.filter { it.kind in kinds }.map { it.id } }
        for (id in ids) end(id, tell = true, reason = AdbReason.OFF)
    }
}
