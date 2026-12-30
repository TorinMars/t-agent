package local.tagent.android.core

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

// A small WebSocket client (RFC 6455) over a socket, for Remote ADB's one connection to the engine ("The connection" in docs/design/android-remote-adb.md): the
// app has no WebSocket library and needs only text and binary messages, ping and close. Plain Kotlin and java.net, so it runs in unit tests (WsClientTest).

class WsException(message: String, val status: Int = 0) : IOException(message)

/** What a connection tells; called on the thread that runs [WsClient.run]. */
interface WsListener {
    fun onText(text: String)
    fun onBinary(bytes: ByteArray)
    /** The connection ended: [code] is the close code the engine sent, or 1006 when it just went away. */
    fun onClosed(code: Int)
}

class WsClient(
    private val scheme: String,
    private val host: String,
    private val port: Int,
    private val path: String,
    private val headers: Map<String, String>,
    private val tls: SSLSocketFactory? = null,
    private val verifier: HostnameVerifier? = null,
    private val connectTimeoutMs: Int = 10_000,
    private val maxMessage: Int = 1024 * 1024,
    /** Where the bytes to the engine go; only a test passes another one. */
    private val outputOf: (Socket) -> OutputStream = { it.getOutputStream() },
    /** The addresses of [host], in the system's order; only a test passes another one. */
    private val resolve: (String) -> Array<InetAddress> = { InetAddress.getAllByName(it) },
) {
    @Volatile private var socket: Socket? = null
    @Volatile private var tcp: Socket? = null // the TCP socket, under TLS too
    private var input: InputStream? = null
    private var output: OutputStream? = null
    private val writeLock = Any()
    private val random = SecureRandom()
    @Volatile private var closing = false

    /** When a frame (a ping or pong too) was last read: the service closes a connection that has been silent for too long. */
    @Volatile var lastReadMs: Long = System.currentTimeMillis()
        private set

    /** Opens the socket and does the handshake. Throws [WsException] with the HTTP status when the engine refuses the upgrade, else an IOException. */
    fun connect() {
        val raw = open()
        raw.soTimeout = connectTimeoutMs
        raw.tcpNoDelay = true
        val live: Socket = if (scheme == "wss") {
            val factory = tls ?: throw WsException("no TLS")
            val secured = factory.createSocket(raw, host, port, true) as SSLSocket
            secured.startHandshake()
            if (verifier != null && !verifier.verify(host, secured.session)) throw WsException("The certificate does not match the address")
            socket = secured
            secured
        } else raw
        input = live.getInputStream().buffered()
        output = outputOf(live).buffered()
        val key = ByteArray(16).also { random.nextBytes(it) }.let { Base64.getEncoder().encodeToString(it) }
        val request = StringBuilder()
        request.append("GET ").append(path).append(" HTTP/1.1\r\n")
        request.append("Host: ").append(if ((scheme == "wss" && port == 443) || (scheme == "ws" && port == 80)) host else "$host:$port").append("\r\n")
        request.append("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n")
        request.append("Sec-WebSocket-Key: ").append(key).append("\r\n")
        for ((name, value) in headers) {
            if (value.any { it == '\r' || it == '\n' }) throw WsException("bad header")
            request.append(name).append(": ").append(value).append("\r\n")
        }
        request.append("\r\n")
        synchronized(writeLock) { output!!.write(request.toString().toByteArray(Charsets.ISO_8859_1)); output!!.flush() }
        val status = readLine() ?: throw EOFException("no answer")
        val code = status.split(' ').getOrNull(1)?.toIntOrNull() ?: throw WsException("bad answer")
        val answer = HashMap<String, String>()
        while (true) {
            val line = readLine() ?: throw EOFException("no answer")
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) answer[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        if (code != 101) throw WsException("The engine answered $code", code)
        val expected = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + GUID).toByteArray(Charsets.ISO_8859_1)))
        if (answer["sec-websocket-accept"] != expected) throw WsException("The answer is not a WebSocket answer")
        raw.soTimeout = 0
    }

    /**
     * The TCP connection to the first address of [host] that answers, as a browser does (one of them can be unreachable, for example IPv6 behind a VPN).
     * All attempts share [connectTimeoutMs]: each gets an equal part of what is left, so one silent address does not use it up.
     */
    private fun open(): Socket {
        val addresses = resolve(host)
        val deadline = System.nanoTime() + connectTimeoutMs * 1_000_000L
        var failure: IOException? = null
        for ((index, address) in addresses.withIndex()) {
            val left = (deadline - System.nanoTime()) / 1_000_000L
            if (left <= 0) break
            val next = Socket()
            socket = next
            tcp = next
            try {
                next.connect(InetSocketAddress(address, port), (left / (addresses.size - index)).toInt().coerceAtLeast(1))
                return next
            } catch (e: IOException) {
                failure = e
                try { next.close() } catch (ignored: IOException) { /* closed already */ }
                if (closing) break
            }
        }
        throw failure ?: SocketTimeoutException("no address answered")
    }

    private fun readLine(): String? {
        val line = StringBuilder()
        val stream = input!!
        while (line.length < 8192) {
            val b = stream.read()
            if (b < 0) return if (line.isEmpty()) null else line.toString()
            if (b == '\n'.code) return line.toString().trimEnd('\r')
            line.append(b.toChar())
        }
        throw WsException("a header line is too long")
    }

    /** Reads messages until the connection ends; call it on its own thread after [connect]. */
    fun run(listener: WsListener) {
        var closeCode = 1006
        try {
            val message = ByteArrayOutputStream()
            var messageOpcode = 0
            while (true) {
                val first = input!!.read()
                if (first < 0) break
                lastReadMs = System.currentTimeMillis()
                val second = input!!.read()
                if (second < 0) break
                val fin = first and 0x80 != 0
                val opcode = first and 0x0f
                val masked = second and 0x80 != 0
                var length = (second and 0x7f).toLong()
                if (length == 126L) length = readN(2)
                else if (length == 127L) length = readN(8)
                if (length < 0 || length > maxMessage) { closeCode = 1009; sendClose(1009); break }
                val mask = if (masked) ByteArray(4).also { readFully(it) } else null
                val payload = ByteArray(length.toInt())
                readFully(payload)
                if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
                when (opcode) {
                    OP_PING -> send(OP_PONG, payload)
                    OP_PONG -> Unit
                    OP_CLOSE -> {
                        closeCode = if (payload.size >= 2) ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff) else 1005
                        if (!closing) sendClose(closeCode)
                        break
                    }
                    OP_TEXT, OP_BINARY, OP_CONTINUATION -> {
                        if (opcode != OP_CONTINUATION) { message.reset(); messageOpcode = opcode }
                        if (message.size() + payload.size > maxMessage) { closeCode = 1009; sendClose(1009); break }
                        message.write(payload)
                        if (fin) {
                            val bytes = message.toByteArray()
                            message.reset()
                            if (messageOpcode == OP_TEXT) listener.onText(String(bytes, Charsets.UTF_8)) else listener.onBinary(bytes)
                        }
                    }
                    else -> { closeCode = 1002; sendClose(1002); break }
                }
            }
        } catch (e: IOException) {
            // The connection broke: the close below tells the listener.
        } finally {
            closeQuietly()
            listener.onClosed(if (closing) 1000 else closeCode)
        }
    }

    private fun readN(count: Int): Long {
        var value = 0L
        for (i in 0 until count) {
            val b = input!!.read()
            if (b < 0) throw EOFException()
            value = (value shl 8) or b.toLong()
        }
        return value
    }

    private fun readFully(target: ByteArray) {
        var at = 0
        while (at < target.size) {
            val n = input!!.read(target, at, target.size - at)
            if (n < 0) throw EOFException()
            at += n
        }
    }

    /**
     * One message from this app (always masked, as the standard asks of a client). False when the connection is gone, or when the write is refused with a
     * RuntimeException: Android refuses network I/O on the main thread that way (NetworkOnMainThreadException, which plain Kotlin here cannot name).
     */
    private fun send(opcode: Int, payload: ByteArray): Boolean {
        val out = output ?: return false
        val mask = ByteArray(4).also { random.nextBytes(it) }
        val frame = ByteArrayOutputStream(payload.size + 14)
        frame.write(0x80 or opcode)
        when {
            payload.size < 126 -> frame.write(0x80 or payload.size)
            payload.size < 65536 -> { frame.write(0x80 or 126); frame.write(payload.size ushr 8); frame.write(payload.size and 0xff) }
            else -> { frame.write(0x80 or 127); for (shift in 56 downTo 0 step 8) frame.write(((payload.size.toLong() ushr shift) and 0xff).toInt()) }
        }
        frame.write(mask)
        val masked = ByteArray(payload.size) { (payload[it].toInt() xor mask[it % 4].toInt()).toByte() }
        frame.write(masked)
        return try {
            synchronized(writeLock) { out.write(frame.toByteArray()); out.flush() }
            true
        } catch (e: IOException) {
            false
        } catch (e: RuntimeException) {
            false
        }
    }

    fun sendText(text: String): Boolean = send(OP_TEXT, text.toByteArray(Charsets.UTF_8))
    fun sendBinary(bytes: ByteArray): Boolean = send(OP_BINARY, bytes)
    fun sendPing(): Boolean = send(OP_PING, ByteArray(0))

    private fun sendClose(code: Int) { send(OP_CLOSE, byteArrayOf((code ushr 8).toByte(), (code and 0xff).toByte())) }

    /** Ends the connection (a close message first); [run] returns. Never throws; on Android call it off the main thread, else no close message goes out. */
    fun close() {
        closing = true
        sendClose(1000)
        closeQuietly()
    }

    // Never throws. Closing TLS writes a last message, which can be refused like any write: the TCP socket under it is closed then.
    private fun closeQuietly() {
        try {
            socket?.close()
        } catch (e: Exception) {
            try { tcp?.close() } catch (ignored: Exception) { /* closed already */ }
        }
    }

    private companion object {
        const val GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        const val OP_CONTINUATION = 0
        const val OP_TEXT = 1
        const val OP_BINARY = 2
        const val OP_CLOSE = 8
        const val OP_PING = 9
        const val OP_PONG = 10
    }
}
