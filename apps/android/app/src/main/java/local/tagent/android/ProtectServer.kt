package local.tagent.android

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.net.LocalSocketAddress
import android.net.VpnService
import android.os.ParcelFileDescriptor
import android.os.Process
import android.system.Os
import local.tagent.android.core.CoreProtect
import java.io.File
import java.io.FileDescriptor

/**
 * Takes the core's own sockets out of the tunnel ("The protect socket" in docs/design/android-vpn.md). The core is a process of this app, so it has the app's
 * UID, and the app can be one of the apps the VPN carries: then every socket of the core would go back into the tunnel. Only the VPN app may call
 * [VpnService.protect], so the core sends each socket's descriptor here before it connects (a unix socket in the app's private folder, one byte with the
 * descriptor as SCM_RIGHTS, like shadowsocks-android's protect_path), and gets one byte back ([CoreProtect.OK] or [CoreProtect.FAILED]). Only the core's
 * process is answered (this app's UID and the pid of the core the launcher started). Runs while the core runs.
 */
class ProtectServer(private val service: VpnService, private val path: File) {
    @Volatile private var server: LocalServerSocket? = null
    @Volatile private var bound: LocalSocket? = null
    /** The pid of the running core, set as soon as the launcher returns it; 0 before. */
    @Volatile var corePid = 0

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
        }, "vpn-protect").apply { isDaemon = true }.start()
    }

    private fun answer(client: LocalSocket) {
        client.use {
            try {
                val peer = client.peerCredentials
                // The launcher returns the pid right after the core's exec; a first socket can only come later, but wait a moment for it to be set.
                val until = System.currentTimeMillis() + CoreProtect.PID_WAIT_MS
                while (corePid <= 0 && System.currentTimeMillis() < until && server != null) Thread.sleep(20)
                if (!CoreProtect.accepts(peer.uid, Process.myUid(), peer.pid, corePid)) return
                client.soTimeout = 2000
                if (client.inputStream.read() < 0) return
                val descriptors: Array<FileDescriptor> = client.ancillaryFileDescriptors ?: emptyArray()
                var protected = 0
                try {
                    if (descriptors.size == 1 && protect(descriptors[0])) protected = 1
                } finally {
                    for (fd in descriptors) try { Os.close(fd) } catch (e: Exception) { /* closed already */ }
                }
                client.outputStream.write(CoreProtect.answer(descriptors.size, protected))
            } catch (e: Exception) {
                // the core gave up waiting; its connection fails
            }
        }
    }

    /** [VpnService.protect] takes an int descriptor: a duplicate of the received one refers to the same socket. */
    private fun protect(fd: FileDescriptor): Boolean = try {
        ParcelFileDescriptor.dup(fd).use { service.protect(it.fd) }
    } catch (e: Exception) {
        false
    }

    fun stop() {
        val old = server
        server = null
        try { old?.close() } catch (e: Exception) { }
        try { bound?.close() } catch (e: Exception) { }
        bound = null
        corePid = 0
        path.delete()
    }
}
