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
    /**
     * The core's exit code when its protected connections get no answer while T-Agent itself is inside the tunnel (`protect.ExitCode` in apps/android/core):
     * the service starts the VPN again with T-Agent outside ([SelfRoute]).
     */
    const val EXIT_NOT_OUTSIDE = 3
    /** How long the app waits for the core's pid to be known before it answers a peer it cannot check yet. */
    const val PID_WAIT_MS = 1000L

    /**
     * Only the core and the private network's helper beside it are answered: a peer with this app's UID and, once the launcher has told it, the pid of one of
     * the two ([helperPid] 0 while there is no helper).
     */
    fun accepts(peerUid: Int, ownUid: Int, peerPid: Int, corePid: Int, helperPid: Int = 0): Boolean =
        peerUid == ownUid && ((corePid > 0 && peerPid == corePid) || (helperPid > 0 && peerPid == helperPid))

    /** Why a peer is not answered (a line of the core's log), or null when it is the core. */
    fun refusal(peerUid: Int, ownUid: Int, peerPid: Int, corePid: Int, helperPid: Int = 0): String? = when {
        accepts(peerUid, ownUid, peerPid, corePid, helperPid) -> null
        peerUid != ownUid -> "a request from another app (uid $peerUid) refused"
        corePid <= 0 -> "a request from pid $peerPid refused: the core's pid is not known yet"
        else -> "a request from pid $peerPid refused: the core is pid $corePid"
    }

    /** Single failures are logged one by one up to this many, then every [LOG_EVERY]th; the counts go on. */
    const val LOG_FIRST = 20
    const val LOG_EVERY = 100

    fun logged(count: Int): Boolean = count <= LOG_FIRST || count % LOG_EVERY == 0

    /** The answer byte for a request that came with `descriptors` descriptors, of which `protected` were taken out of the tunnel. */
    fun answer(descriptors: Int, protected: Int): Int = if (descriptors == 1 && protected == 1) OK else FAILED
}
