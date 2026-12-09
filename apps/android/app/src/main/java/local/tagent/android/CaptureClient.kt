package local.tagent.android

import android.content.Context
import android.net.LocalSocket
import android.net.LocalSocketAddress
import local.tagent.android.core.Capture
import java.io.File

/**
 * The capture commands to the running core ("HTTP/HTTPS capture" in docs/design/android-vpn.md): a unix socket in the app's private files folder (only this app's
 * UID can open it; the core checks the peer too). One request per connection, one JSON line each way. For a background thread; null when the core did not answer.
 */
object CaptureClient {
    fun dir(context: Context): File = File(context.noBackupFilesDir, "vpn/capture").also { it.mkdirs() }
    fun controlPath(context: Context): File = File(dir(context), "control.sock")
    fun uidPath(context: Context): File = File(dir(context), "uid.sock")

    fun call(context: Context, command: String, payload: String = "", timeoutMs: Int = 15_000): Map<*, *>? {
        val path = controlPath(context)
        if (!path.exists()) return null
        return try {
            LocalSocket(LocalSocket.SOCKET_STREAM).use { socket ->
                socket.connect(LocalSocketAddress(path.absolutePath, LocalSocketAddress.Namespace.FILESYSTEM))
                socket.soTimeout = timeoutMs
                socket.outputStream.write((Capture.request(command, payload) + "\n").toByteArray(Charsets.UTF_8))
                socket.outputStream.flush()
                // An answer is at most about 100 records with 8 KiB bodies; 16 MB is far above it.
                val text = socket.inputStream.bufferedReader(Charsets.UTF_8).readLine()?.take(16 * 1024 * 1024)
                Capture.parse(text)
            }
        } catch (e: Exception) {
            null
        }
    }
}
