package local.tagent.android.core

// Why the live connection of the notifications says "Can't reach <engine>" ("Notifications" in docs/design/android-app.md): the kind of the last failed poll,
// finer than [PollFailure] (which the Battery section lists and which stays as it is: it lumps a refused connection, an address that is not found and a
// connect time-out under `connect`, and a certificate problem under `reset`). Only the kind and, for an answer, its status number are kept: no address, no
// cookie, no token, no error message. No android.* import: covered by UnreachableReasonTest.

/** The kind of one failed poll (or of a poll that could not be made), and the status number of an answer that was not 200. */
class UnreachableReason private constructor(val kind: Kind, val status: Int? = null) {
    enum class Kind {
        /** The connection was made but no answer came in time (the read time-out). */
        READ_TIMEOUT,

        /** The connection could not be made in time. */
        CONNECT_TIMEOUT,

        /** The address could not be found (DNS). */
        NO_HOST,

        /** The engine's machine said no: connection refused. */
        REFUSED,

        /** No route: the network is unreachable. */
        NO_ROUTE,

        /** The connection could not be made, for another reason. */
        CONNECT_FAILED,

        /** The connection was closed or reset while it was used. */
        RESET,

        /** The certificate of the address was not accepted. */
        CERTIFICATE,

        /** The secure connection could not be made, for another reason. */
        TLS,

        /** An answer that was not 200 (a gateway's 502 or 504, a 404, ...): [status]. */
        HTTP,

        /** A 200 that is not an answer of the engine (a sign-in page of a Wi-Fi, a proxy's page). */
        BAD_ANSWER,

        /** The app has no login for the address it tried. */
        NO_LOGIN,

        OTHER,
    }

    override fun equals(other: Any?) = other is UnreachableReason && other.kind == kind && other.status == status

    override fun hashCode() = kind.hashCode() * 31 + (status ?: 0)

    override fun toString() = "UnreachableReason($kind${status?.let { " $it" } ?: ""})"

    companion object {
        val READ_TIMEOUT = UnreachableReason(Kind.READ_TIMEOUT)
        val CONNECT_TIMEOUT = UnreachableReason(Kind.CONNECT_TIMEOUT)
        val NO_HOST = UnreachableReason(Kind.NO_HOST)
        val REFUSED = UnreachableReason(Kind.REFUSED)
        val NO_ROUTE = UnreachableReason(Kind.NO_ROUTE)
        val CONNECT_FAILED = UnreachableReason(Kind.CONNECT_FAILED)
        val RESET = UnreachableReason(Kind.RESET)
        val CERTIFICATE = UnreachableReason(Kind.CERTIFICATE)
        val TLS = UnreachableReason(Kind.TLS)
        val BAD_ANSWER = UnreachableReason(Kind.BAD_ANSWER)
        val NO_LOGIN = UnreachableReason(Kind.NO_LOGIN)
        val OTHER = UnreachableReason(Kind.OTHER)

        /** An answer with this status that was not a 200. */
        fun http(status: Int) = UnreachableReason(Kind.HTTP, status)

        private const val CHAIN_DEPTH = 8

        private fun chain(error: Throwable): List<Throwable> {
            val list = ArrayList<Throwable>()
            var next: Throwable? = error
            while (next != null && list.size < CHAIN_DEPTH && list.none { it === next }) {
                list.add(next)
                next = next.cause
            }
            return list
        }

        /** The kind an exception of a call tells (the message is read for the kind and then dropped). */
        fun of(error: Throwable): UnreachableReason {
            val causes = chain(error)
            if (causes.any { it is java.security.cert.CertificateException || it is javax.net.ssl.SSLPeerUnverifiedException || it is java.security.cert.CertPathValidatorException }) return CERTIFICATE
            val message = (error.message ?: "").lowercase()
            return when (error) {
                is java.net.UnknownHostException -> NO_HOST
                is java.net.NoRouteToHostException -> NO_ROUTE
                is java.net.SocketTimeoutException -> if (message.contains("connect")) CONNECT_TIMEOUT else READ_TIMEOUT
                is java.net.ConnectException -> when {
                    message.contains("refused") -> REFUSED
                    message.contains("unreachable") || message.contains("enetunreach") || message.contains("ehostunreach") -> NO_ROUTE
                    message.contains("timed out") || message.contains("etimedout") -> CONNECT_TIMEOUT
                    else -> CONNECT_FAILED
                }
                is javax.net.ssl.SSLHandshakeException ->
                    // A handshake cut by the other side or the network is a reset, not a problem of the secure connection.
                    if (causes.any { it is java.net.SocketException || it is java.io.EOFException }) RESET else TLS
                is java.io.IOException -> RESET
                else -> OTHER
            }
        }
    }
}

/** The last failed attempt: its kind and when (wall clock, ms). */
data class LastFailure(val reason: UnreachableReason, val atMs: Long)

/** The extra line under "Can't reach <engine>": how long ago the last attempt was ([ago], as "just now", "2 min ago", "3 h ago") and why it failed. */
data class UnreachableLine(val ago: EngineNodes.Ago, val reason: UnreachableReason) {
    companion object {
        /** The line at [nowMs]; null when no failure is known (an engine that was never tried since the app started). */
        fun of(last: LastFailure?, nowMs: Long): UnreachableLine? = last?.let { UnreachableLine(EngineNodes.ago(nowMs - it.atMs), it.reason) }
    }
}
