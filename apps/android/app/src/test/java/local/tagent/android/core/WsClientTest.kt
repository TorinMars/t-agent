package local.tagent.android.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.FilterOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class WsClientTest {
    /** A one-connection WebSocket server: the handshake, then a frame reader for what the client sends and a frame writer for what it answers. */
    private class Server(val refuseWith: Int? = null) {
        val socket = ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
        val port = socket.localPort
        val requests = LinkedBlockingQueue<String>()
        val received = LinkedBlockingQueue<Pair<Int, ByteArray>>()
        /** Counted down when the client's side of the connection has ended. */
        val ended = CountDownLatch(1)
        @Volatile var out: OutputStream? = null
        private var peer: Socket? = null

        fun start() = Thread {
            peer = socket.accept()
            val input = peer!!.getInputStream()
            out = peer!!.getOutputStream()
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
            requests.add(head.toString())
            val key = Regex("Sec-WebSocket-Key: (.+)\r\n").find(head)!!.groupValues[1]
            if (refuseWith != null) {
                out!!.write("HTTP/1.1 $refuseWith Nope\r\nContent-Length: 0\r\n\r\n".toByteArray()); out!!.flush(); peer!!.close(); return@Thread
            }
            val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            out!!.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray()); out!!.flush()
            try {
                while (true) {
                    val (opcode, payload) = readFrame(input) ?: break
                    received.add(opcode to payload)
                    if (opcode == 8) break
                }
            } catch (e: Exception) { /* the client left */ }
            ended.countDown()
        }.also { it.isDaemon = true; it.start() }

        private fun readFrame(input: InputStream): Pair<Int, ByteArray>? {
            val first = input.read(); if (first < 0) return null
            val second = input.read()
            var length = (second and 0x7f).toLong()
            if (length == 126L) length = ((input.read() shl 8) or input.read()).toLong()
            else if (length == 127L) { length = 0; repeat(8) { length = (length shl 8) or input.read().toLong() } }
            assertTrue("a client frame is masked", second and 0x80 != 0)
            val mask = ByteArray(4).also { input.readNBytes(it, 0, 4) }
            val payload = input.readNBytes(length.toInt())
            for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            return (first and 0x0f) to payload
        }

        fun send(opcode: Int, payload: ByteArray, fin: Boolean = true) {
            val o = out!!
            o.write((if (fin) 0x80 else 0) or opcode)
            when {
                payload.size < 126 -> o.write(payload.size)
                payload.size < 65536 -> { o.write(126); o.write(payload.size ushr 8); o.write(payload.size and 0xff) }
                else -> { o.write(127); for (shift in 56 downTo 0 step 8) o.write(((payload.size.toLong() ushr shift) and 0xff).toInt()) }
            }
            o.write(payload); o.flush()
        }

        fun stop() { try { peer?.close() } catch (e: Exception) { /* closed */ }; socket.close() }
    }

    private class Heard : WsListener {
        val texts = LinkedBlockingQueue<String>()
        val binaries = LinkedBlockingQueue<ByteArray>()
        val closed = LinkedBlockingQueue<Int>()
        override fun onText(text: String) { texts.add(text) }
        override fun onBinary(bytes: ByteArray) { binaries.add(bytes) }
        override fun onClosed(code: Int) { closed.add(code) }
    }

    private fun client(server: Server, headers: Map<String, String> = emptyMap(), max: Int = 1024 * 1024) =
        WsClient("ws", "127.0.0.1", server.port, "/api/android-app/adb/ws", headers, maxMessage = max)

    @Test
    fun handshakeSendsThePathAndTheHeaders() {
        val server = Server().also { it.start() }
        try {
            val ws = client(server, mapOf("Cookie" to "sid=abc", "User-Agent" to "T-AgentAndroid/1.0"))
            ws.connect()
            val request = server.requests.poll(2, TimeUnit.SECONDS)!!
            assertTrue(request.startsWith("GET /api/android-app/adb/ws HTTP/1.1\r\n"))
            assertTrue(request.contains("Cookie: sid=abc\r\n"))
            assertTrue(request.contains("User-Agent: T-AgentAndroid/1.0\r\n"))
            assertTrue(request.contains("Upgrade: websocket"))
            ws.close()
        } finally { server.stop() }
    }

    @Test
    fun theNextAddressIsTriedWhenOneDoesNotAnswer() {
        val server = Server().also { it.start() }
        try {
            // The server listens on 127.0.0.1 only: 127.0.0.2 refuses (Linux) or stays silent for its part of the time (macOS). Loopback addresses, so a
            // proxy of the machine is not asked.
            val addresses = arrayOf("127.0.0.2", "127.0.0.1").map { java.net.InetAddress.getByName(it) }.toTypedArray()
            val ws = WsClient("ws", "speech.example", server.port, "/", emptyMap(), connectTimeoutMs = 3000, resolve = { addresses })
            val begin = System.currentTimeMillis()
            ws.connect()
            assertTrue("within the one time limit", System.currentTimeMillis() - begin < 3000)
            assertTrue(server.requests.poll(2, TimeUnit.SECONDS)!!.contains("Host: speech.example:${server.port}\r\n"))
            ws.close()
        } finally { server.stop() }
    }

    @Test
    fun whenNoAddressAnswersTheLastErrorIsThrown() {
        val free = ServerSocket(0).let { val port = it.localPort; it.close(); port }
        val addresses = arrayOf(java.net.InetAddress.getByName("127.0.0.1"), java.net.InetAddress.getByName("127.0.0.2"))
        try {
            WsClient("ws", "speech.example", free, "/", emptyMap(), connectTimeoutMs = 2000, resolve = { addresses }).connect()
            fail("expected a failure")
        } catch (e: java.io.IOException) {
            assertTrue(e !is WsException)
        }
    }

    @Test
    fun aRefusedUpgradeThrowsWithTheStatus() {
        val server = Server(refuseWith = 409).also { it.start() }
        try {
            try { client(server).connect(); fail("expected a refusal") } catch (e: WsException) { assertEquals(409, e.status) }
        } finally { server.stop() }
    }

    @Test
    fun messagesGoBothWaysAndFragmentsJoin() {
        val server = Server().also { it.start() }
        try {
            val ws = client(server)
            ws.connect()
            val heard = Heard()
            val runner = Thread { ws.run(heard) }.also { it.isDaemon = true; it.start() }
            assertTrue(ws.sendText("hello"))
            assertTrue(ws.sendBinary(ByteArray(70_000) { (it % 251).toByte() }))
            val first = server.received.poll(2, TimeUnit.SECONDS)!!
            assertEquals(1, first.first); assertEquals("hello", String(first.second))
            val second = server.received.poll(2, TimeUnit.SECONDS)!!
            assertEquals(2, second.first); assertEquals(70_000, second.second.size); assertEquals(250, second.second[250].toInt() and 0xff)
            server.send(1, "state".toByteArray())
            server.send(2, byteArrayOf(1, 2), fin = false)
            server.send(0, byteArrayOf(3, 4))
            assertEquals("state", heard.texts.poll(2, TimeUnit.SECONDS))
            assertArrayEquals(byteArrayOf(1, 2, 3, 4), heard.binaries.poll(2, TimeUnit.SECONDS))
            // A ping is answered with a pong that carries the same bytes.
            server.send(9, byteArrayOf(5))
            val pong = server.received.poll(2, TimeUnit.SECONDS)!!
            assertEquals(10, pong.first); assertArrayEquals(byteArrayOf(5), pong.second)
            // A close from the engine ends the loop with its code.
            server.send(8, byteArrayOf(0x0f.toByte(), 0xa0.toByte()))
            assertEquals(4000, heard.closed.poll(2, TimeUnit.SECONDS))
            runner.join(2000)
        } finally { server.stop() }
    }

    @Test
    fun aMessageOverTheLimitClosesWith1009() {
        val server = Server().also { it.start() }
        try {
            val ws = client(server, max = 100)
            ws.connect()
            val heard = Heard()
            Thread { ws.run(heard) }.also { it.isDaemon = true; it.start() }
            server.send(2, ByteArray(101))
            assertEquals(1009, heard.closed.poll(2, TimeUnit.SECONDS))
        } finally { server.stop() }
    }

    @Test
    fun aConnectionThatBreaksReports1006AndOurCloseReports1000() {
        val server = Server().also { it.start() }
        try {
            val ws = client(server)
            ws.connect()
            val heard = Heard()
            Thread { ws.run(heard) }.also { it.isDaemon = true; it.start() }
            Thread.sleep(100)
            server.stop()
            assertEquals(1006, heard.closed.poll(2, TimeUnit.SECONDS))
        } finally { server.stop() }
        val second = Server().also { it.start() }
        try {
            val ws = client(second)
            ws.connect()
            val heard = Heard()
            val latch = CountDownLatch(1)
            Thread { ws.run(heard); latch.countDown() }.also { it.isDaemon = true; it.start() }
            ws.close()
            assertTrue(latch.await(2, TimeUnit.SECONDS))
            assertEquals(1000, heard.closed.poll(1, TimeUnit.SECONDS))
            val frame = second.received.poll(2, TimeUnit.SECONDS)!!
            assertEquals(8, frame.first)
            assertArrayEquals(byteArrayOf(0x03, 0xe8.toByte()), frame.second)
        } finally { second.stop() }
    }

    @Test
    fun closeDoesNotThrowWhenTheWriteIsRefused() {
        // As Android does for a write on the main thread: a RuntimeException, not an IOException.
        val refuse = AtomicBoolean(false)
        val server = Server().also { it.start() }
        try {
            val ws = WsClient("ws", "127.0.0.1", server.port, "/", emptyMap(), outputOf = { socket ->
                object : FilterOutputStream(socket.getOutputStream()) {
                    override fun write(bytes: ByteArray, off: Int, len: Int) {
                        if (refuse.get()) throw RuntimeException("no network on this thread")
                        out.write(bytes, off, len)
                    }
                }
            })
            ws.connect()
            val heard = Heard()
            val runner = Thread { ws.run(heard) }.also { it.isDaemon = true; it.start() }
            refuse.set(true)
            assertFalse(ws.sendPing())
            ws.close()
            assertEquals(1000, heard.closed.poll(2, TimeUnit.SECONDS))
            runner.join(2000)
            assertTrue("the socket is closed", server.ended.await(2, TimeUnit.SECONDS))
            assertTrue("nothing was sent", server.received.isEmpty())
        } finally { server.stop() }
    }
}
