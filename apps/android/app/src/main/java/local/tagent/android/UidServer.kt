package local.tagent.android

import android.net.ConnectivityManager
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.os.Process
import androidx.annotation.RequiresApi
import local.tagent.android.core.CaptureUid
import java.io.File
import java.net.InetSocketAddress

/**
 * Tells the core which app owns a connection of the tunnel ("HTTP/HTTPS capture" in docs/design/android-vpn.md). Android answers
 * ConnectivityManager.getConnectionOwnerUid only to the VPN app itself, so the core (a child process) asks here: a unix socket in the app's private folder, one
 * line "tcp <source> <destination>" in, the UID (or -1) out. Only a peer with this app's UID is answered. Runs while the core runs.
 */
@RequiresApi(29)
class UidServer(private val connectivity: ConnectivityManager, private val path: File) {
    @Volatile private var server: LocalServerSocket? = null
    @Volatile private var bound: LocalSocket? = null

    fun start() {
        stop()
        path.delete()
        val socket = LocalSocket(LocalSocket.SOCKET_STREAM)
        socket.bind(LocalSocketAddress(path.absolutePath, LocalSocketAddress.Namespace.FILESYSTEM))
        path.setReadable(false, false); path.setWritable(false, false); path.setReadable(true, true); path.setWritable(true, true)
        val listening = LocalServerSocket(socket.fileDescriptor)
        bound = socket
        server = listening
        Thread({
            while (server === listening) {
                val client = try { listening.accept() } catch (e: Exception) { break }
                Live.background { answer(client) }
            }
        }, "vpn-uid").apply { isDaemon = true }.start()
    }

    private fun answer(client: LocalSocket) {
        client.use {
            try {
                if (client.peerCredentials.uid != Process.myUid()) return
                client.soTimeout = 2000
                val line = client.inputStream.bufferedReader().readLine()?.take(200) ?: return
                val query = CaptureUid.parse(line)
                val uid = if (query == null) -1 else try {
                    connectivity.getConnectionOwnerUid(query.protocol, InetSocketAddress(query.sourceHost, query.sourcePort), InetSocketAddress(query.targetHost, query.targetPort))
                } catch (e: Exception) {
                    -1
                }
                client.outputStream.write("${if (uid < 0) -1 else uid}\n".toByteArray())
            } catch (e: Exception) {
                // the core gave up waiting
            }
        }
    }

    fun stop() {
        val old = server
        server = null
        try { old?.close() } catch (e: Exception) { }
        try { bound?.close() } catch (e: Exception) { }
        bound = null
        path.delete()
    }
}
