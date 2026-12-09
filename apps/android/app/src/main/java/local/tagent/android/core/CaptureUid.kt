package local.tagent.android.core

/** A question of the core about a connection's owner: "tcp 172.19.0.1:40000 93.184.216.34:443" ("HTTP/HTTPS capture" in docs/design/android-vpn.md). */
object CaptureUid {
    /** IPPROTO_TCP and IPPROTO_UDP, as ConnectivityManager.getConnectionOwnerUid takes them. */
    const val TCP = 6
    const val UDP = 17

    data class Query(val protocol: Int, val sourceHost: String, val sourcePort: Int, val targetHost: String, val targetPort: Int)

    /** "host:port" or "[v6]:port"; null when it is not an address with a port. */
    fun address(text: String): Pair<String, Int>? {
        val colon = text.lastIndexOf(':')
        if (colon <= 0) return null
        val port = text.substring(colon + 1).toIntOrNull()?.takeIf { it in 0..65535 } ?: return null
        var host = text.substring(0, colon)
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length - 1)
        if (host.isEmpty() || !host.all { it.isLetterOrDigit() || it == '.' || it == ':' || it == '%' }) return null
        // Only literal addresses: a name here would make Java resolve it.
        if (!(host.contains(':') || host.all { it.isDigit() || it == '.' })) return null
        return host to port
    }

    fun parse(line: String): Query? {
        val parts = line.trim().split(' ')
        if (parts.size != 3) return null
        val protocol = when (parts[0]) { "tcp" -> TCP; "udp" -> UDP; else -> return null }
        val source = address(parts[1]) ?: return null
        val target = address(parts[2]) ?: return null
        return Query(protocol, source.first, source.second, target.first, target.second)
    }
}
