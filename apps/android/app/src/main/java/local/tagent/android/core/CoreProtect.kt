package local.tagent.android.core

/**
 * The rules of the protect socket ("The protect socket" in docs/design/android-vpn.md), kept apart from Android so the JVM tests can check them. The core sends
 * each of its network sockets' descriptors with one byte; the app takes the socket out of the tunnel (VpnService.protect) and answers one byte.
 */
object CoreProtect {
    /** The answer when the socket was protected. */
    const val OK = 0
    /** The answer when it was not (no descriptor, more than one, or Android refused); the core then fails that connection. */
    const val FAILED = 1
    /** How long the app waits for the core's pid to be known before it answers a peer it cannot check yet. */
    const val PID_WAIT_MS = 1000L

    /** Only the core is answered: a peer with this app's UID and, once the launcher has told it, the core's pid. */
    fun accepts(peerUid: Int, ownUid: Int, peerPid: Int, corePid: Int): Boolean = peerUid == ownUid && corePid > 0 && peerPid == corePid

    /** The answer byte for a request that came with `descriptors` descriptors, of which `protected` were taken out of the tunnel. */
    fun answer(descriptors: Int, protected: Int): Int = if (descriptors == 1 && protected == 1) OK else FAILED
}
