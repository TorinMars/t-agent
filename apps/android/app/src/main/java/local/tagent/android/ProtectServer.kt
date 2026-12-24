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
import java.util.concurrent.atomic.AtomicInteger

/**
 * Takes the core's own sockets out of the tunnel ("The protect socket" in docs/design/android-vpn.md). The core is a process of this app, so it has the app's
 * UID, and the app can be one of the apps the VPN carries: then every socket of the core would go back into the tunnel. Only the VPN app may call
 * [VpnService.protect], so the core sends each socket's descriptor here before it connects (a unix socket in the app's private folder, one byte with the
 * descriptor as SCM_RIGHTS, like shadowsocks-android's protect_path), and gets one byte back ([CoreProtect.OK] or [CoreProtect.FAILED]). Only the core's
 * process is answered (this app's UID and the pid of the core the launcher started). Runs while the core runs. What it does goes to the core's log through
 * `log` (level, message): the first socket it protected, every request it refused and why, every socket Android did not protect, and the counts at the end.
 */
class ProtectServer(private val service: VpnService, private val path: File, private val log: (String, String) -> Unit = { _, _ -> }) {
    @Volatile private var server: LocalServerSocket? = null
    @Volatile private var bound: LocalSocket? = null
    /** The pid of the running core, set as soon as the launcher returns it; 0 before. */
    @Volatile var corePid = 0
    /** The pid of the private network's helper beside the core ([MeshBeside]), whose hub socket leaves the tunnel the same way; 0 without one. */
    @Volatile var helperPid = 0
    private val protectedCount = AtomicInteger()
    private val refusedCount = AtomicInteger()

    fun start() {
        stop()
        path.delete()
        val socket = LocalSocket(LocalSocket.SOCKET_STREAM)
        socket.bind(LocalSocketAddress(path.absolutePath, LocalSocketAddress.Namespace.FILESYSTEM))
        path.setReadable(false, false); path.setWritable(false, false); path.setReadable(true, true); path.setWritable(true, true)
        val listening = LocalServerSocket(socket.fileDescriptor)
        bound = socket
        server = listening
        protectedCount.set(0)
        refusedCount.set(0)
        log("info", "protect: serving the core's sockets at ${path.absolutePath}")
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
                while (!CoreProtect.accepts(peer.uid, Process.myUid(), peer.pid, corePid, helperPid) && peer.uid == Process.myUid() && System.currentTimeMillis() < until && server != null) Thread.sleep(20)
                if (!CoreProtect.accepts(peer.uid, Process.myUid(), peer.pid, corePid, helperPid)) {
                    refused(CoreProtect.refusal(peer.uid, Process.myUid(), peer.pid, corePid, helperPid) ?: "a request refused")
                    client.outputStream.write(CoreProtect.FAILED)
                    return
                }
                client.soTimeout = 2000
                if (client.inputStream.read() < 0) return
                val descriptors: Array<FileDescriptor> = client.ancillaryFileDescriptors ?: emptyArray()
                var protected = 0
                var problem: String? = null
                try {
                    if (descriptors.size != 1) {
                        problem = "a request came with ${descriptors.size} descriptors instead of one"
                    } else {
                        val (ok, why) = protect(descriptors[0])
                        if (ok) protected = 1 else problem = why
                    }
                } finally {
                    for (fd in descriptors) try { Os.close(fd) } catch (e: Exception) { /* closed already */ }
                }
                val failure = problem
                if (failure == null) {
                    if (protectedCount.incrementAndGet() == 1) log("info", "protect: first socket of the core protected (VpnService.protect returned true)")
                } else {
                    refused(failure)
                }
                client.outputStream.write(CoreProtect.answer(descriptors.size, protected))
            } catch (e: Exception) {
                // the core gave up waiting; its connection fails
            }
        }
    }

    private fun refused(why: String) {
        val count = refusedCount.incrementAndGet()
        if (CoreProtect.logged(count)) log("warning", "protect: $why ($count refused, ${protectedCount.get()} protected so far)")
    }

    /** [VpnService.protect] takes an int descriptor: a duplicate of the received one refers to the same socket. True, or false with the reason. */
    private fun protect(fd: FileDescriptor): Pair<Boolean, String?> = try {
        if (ParcelFileDescriptor.dup(fd).use { service.protect(it.fd) }) true to null
        else false to "Android did not protect a socket of the core (VpnService.protect returned false)"
    } catch (e: Exception) {
        false to "protecting a socket of the core failed: ${e.javaClass.simpleName}: ${e.message}"
    }

    fun stop() {
        val old = server
        server = null
        if (old != null && (protectedCount.get() > 0 || refusedCount.get() > 0)) {
            log("info", "protect: ${protectedCount.get()} sockets of the core protected, ${refusedCount.get()} refused")
        }
        try { old?.close() } catch (e: Exception) { }
        try { bound?.close() } catch (e: Exception) { }
        bound = null
        corePid = 0
        helperPid = 0
        path.delete()
    }
}
