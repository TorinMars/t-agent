package local.tagent.android.core

// Addresses: parsing of http(s) addresses, the form the app keeps server addresses in, and what the person types on the Connect screen.
// Plain Kotlin, no android.* (java.net.URI and android.net.Uri differ in the corners; this parser is the same on the phone and in the unit tests).
// Addresses are Strings everywhere in the core.

/** The parts of an http(s) address. [host] keeps the brackets of an IPv6 address and is not changed to lower case. */
data class ParsedUrl(
    val scheme: String,
    val host: String,
    val port: Int?,
    val hasUserInfo: Boolean,
    val path: String,
    val hasQuery: Boolean,
    val query: String,
    val hasFragment: Boolean,
    val fragment: String,
) {
    /** The port that applies: the written one, else 80 or 443. */
    val effectivePort: Int get() = port ?: if (scheme == "https") 443 else 80
}

/** Scheme, host and effective port of an http(s) address, for comparing two addresses. */
data class Origin(val scheme: String, val host: String, val port: Int)

object Urls {
    const val MAX_ADDRESS_LENGTH = 300

    /** The lower case scheme of any URL text ("mailto", "about", "blob", ...), or null when it has none. */
    fun schemeOf(text: String): String? {
        val colon = text.indexOf(':')
        if (colon <= 0) return null
        val scheme = text.substring(0, colon)
        if (!scheme[0].isLetter() || scheme[0].code > 127) return null
        if (!scheme.all { (it.code < 128 && it.isLetterOrDigit()) || it == '+' || it == '-' || it == '.' }) return null
        return scheme.lowercase()
    }

    /** Parses an http(s) address; null for anything else, for no host, and for a bad port (not 1 to 65535). */
    fun parse(text: String): ParsedUrl? {
        val scheme = schemeOf(text) ?: return null
        if (scheme != "http" && scheme != "https") return null
        var rest = text.substring(scheme.length + 1)
        if (!rest.startsWith("//")) return null
        rest = rest.substring(2)
        var fragment = ""
        var hasFragment = false
        val hash = rest.indexOf('#')
        if (hash >= 0) {
            hasFragment = true
            fragment = rest.substring(hash + 1)
            rest = rest.substring(0, hash)
        }
        var query = ""
        var hasQuery = false
        val question = rest.indexOf('?')
        if (question >= 0) {
            hasQuery = true
            query = rest.substring(question + 1)
            rest = rest.substring(0, question)
        }
        val slash = rest.indexOf('/')
        val authority = if (slash >= 0) rest.substring(0, slash) else rest
        val path = if (slash >= 0) rest.substring(slash) else ""
        var hostPort = authority
        var userInfo = false
        val at = authority.lastIndexOf('@')
        if (at >= 0) {
            userInfo = true
            hostPort = authority.substring(at + 1)
        }
        val host: String
        var portText: String? = null
        if (hostPort.startsWith("[")) {
            val close = hostPort.indexOf(']')
            if (close < 0) return null
            host = hostPort.substring(0, close + 1)
            val after = hostPort.substring(close + 1)
            if (after.isNotEmpty()) {
                if (!after.startsWith(":")) return null
                portText = after.substring(1)
            }
        } else {
            val colon = hostPort.lastIndexOf(':')
            if (colon >= 0) {
                host = hostPort.substring(0, colon)
                portText = hostPort.substring(colon + 1)
            } else {
                host = hostPort
            }
        }
        if (host.isEmpty() || host == "[]") return null
        var port: Int? = null
        if (portText != null) {
            if (portText.isEmpty() || portText.length > 5 || !portText.all { it in '0'..'9' }) return null
            val value = portText.toInt()
            if (value !in 1..65535) return null
            port = value
        }
        return ParsedUrl(scheme, host, port, userInfo, path, hasQuery, query, hasFragment, fragment)
    }

    fun origin(text: String): Origin? {
        val parsed = parse(text) ?: return null
        return Origin(parsed.scheme, normalizeHost(parsed.host), parsed.effectivePort)
    }

    /** Lower case; an IPv6 address gets its brackets. */
    fun normalizeHost(host: String): String {
        val lower = host.lowercase()
        return if (lower.contains(':') && !lower.startsWith("[")) "[$lower]" else lower
    }

    fun sameOrigin(a: String, b: String): Boolean {
        val first = origin(a) ?: return false
        val second = origin(b) ?: return false
        return first == second
    }

    /** `scheme://host[:port]` of an address, without a default port: the form an origin rule of the WebView takes. Null when it is not http(s). */
    fun originRule(text: String): String? {
        val parsed = parse(text) ?: return null
        val host = normalizeHost(parsed.host)
        val port = parsed.port
        val defaultPort = if (parsed.scheme == "https") 443 else 80
        return parsed.scheme + "://" + host + (if (port != null && port != defaultPort) ":$port" else "")
    }

    /** True for a control character, a line or paragraph separator or a bidirectional override: nothing a name or address may hold. */
    fun hasUnsafeCharacters(text: String): Boolean = text.any { ch ->
        val v = ch.code
        v < 0x20 || v == 0x7F || v in 0x80..0x9F || v == 0x2028 || v == 0x2029 || v in 0x202A..0x202E || v in 0x2066..0x2069
    }

    private fun isBase64UrlChar(ch: Char) = ch in '0'..'9' || ch in 'A'..'Z' || ch in 'a'..'z' || ch == '-' || ch == '_'

    private fun isPlainHost(rawHost: String): Boolean {
        var host = rawHost
        val bracketed = host.startsWith("[") && host.endsWith("]")
        if (bracketed) host = host.substring(1, host.length - 1)
        if (host.isEmpty() || host.length > 253) return false
        // Brackets hold an IPv6 address and nothing else.
        if (bracketed != host.contains(':')) return false
        if (bracketed) return host.all { it in '0'..'9' || it in 'A'..'F' || it in 'a'..'f' || it == ':' || it == '.' }
        return host.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '-' || it == '.' || it == '_' }
    }

    /**
     * An http(s) address of a server as the app keeps it: scheme and host in lower case, a plain host, no user, no password, no query,
     * no fragment, a trailing slash dropped, and nothing in the path but plain characters. Null when it is none of that.
     */
    fun validatedBase(text: String): String? {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_ADDRESS_LENGTH || hasUnsafeCharacters(trimmed) || trimmed.contains(' ')) return null
        val parsed = parse(trimmed) ?: return null
        if (!isPlainHost(parsed.host) || parsed.hasUserInfo || parsed.hasQuery || parsed.hasFragment) return null
        var path = parsed.path
        while (path.endsWith("/")) path = path.dropLast(1)
        if (path.isNotEmpty()) {
            if (!path.startsWith("/") || path.contains("..") || path.contains("//")) return null
            if (!path.all { isBase64UrlChar(it) || it == '.' || it == '~' || it == '/' || it == '%' }) return null
        }
        val port = parsed.port
        return parsed.scheme + "://" + normalizeHost(parsed.host) + (if (port != null) ":$port" else "") + path
    }

    private fun isLocalLookingHost(host: String): Boolean {
        val lower = host.lowercase()
        if (lower == "localhost" || lower.endsWith(".local") || !lower.contains('.')) return true
        val numbers = lower.split('.')
        return numbers.size == 4 && numbers.all { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }
    }

    /**
     * What the person typed on the Connect screen, as the server's origin (scheme://host[:port], no path). With no scheme, a local looking
     * host (an IP address, localhost, *.local, a name without a dot) gets http and any other host gets https. A path, query or fragment
     * copied from the browser is dropped. Null when it is not an address.
     */
    fun manualAddress(text: String): String? {
        var typed = text.trim()
        if (typed.isEmpty() || typed.length > MAX_ADDRESS_LENGTH || typed.contains(' ')) return null
        if (!typed.contains("://")) {
            val end = typed.indexOfFirst { it == '/' || it == '?' || it == '#' }
            val hostPart = if (end >= 0) typed.substring(0, end) else typed
            if (hostPart.contains('@')) return null
            var host = hostPart
            if (!host.startsWith("[")) {
                val colon = host.lastIndexOf(':')
                if (colon >= 0) host = host.substring(0, colon)
            }
            typed = (if (isLocalLookingHost(host)) "http://" else "https://") + typed
        }
        val parsed = parse(typed) ?: return null
        if (parsed.hasUserInfo) return null
        val port = parsed.port
        return validatedBase(parsed.scheme + "://" + parsed.host + (if (port != null) ":$port" else ""))
    }

    /**
     * True for an address on the local network: an IPv4 address of a private or link-local range, a loopback address, `localhost`, a name
     * ending in `.local` or a name without a dot. Everything else is a remote address.
     */
    fun isLocalNetworkAddress(url: String): Boolean {
        val parsed = parse(url) ?: return false
        val host = normalizeHost(parsed.host)
        if (host.startsWith("[")) {
            val inner = host.substring(1, host.length - 1)
            return inner == "::1" || inner.startsWith("fe80:") || inner.startsWith("fc") || inner.startsWith("fd")
        }
        if (host == "localhost" || host.endsWith(".local") || !host.contains('.')) return true
        val numbers = host.split('.')
        if (numbers.size == 4 && numbers.all { it.isNotEmpty() && it.length <= 3 && it.all { c -> c in '0'..'9' } }) {
            val a = numbers[0].toInt()
            val b = numbers[1].toInt()
            return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254)
        }
        return false
    }

    /** `<base><path>` where [path] starts with one "/" (never "//"); null when it would leave the origin of [base]. */
    fun serverPageUrl(base: String, path: String): String? {
        if (!path.startsWith("/") || path.startsWith("//")) return null
        var root = base
        while (root.endsWith("/")) root = root.dropLast(1)
        val url = root + path
        return if (sameOrigin(url, base)) url else null
    }

    /** The path, query and fragment of an address of the server (to load the same page at another address), or null. */
    fun pagePath(url: String?, server: String): String? {
        if (url == null || !sameOrigin(url, server)) return null
        val parsed = parse(url) ?: return null
        var path = parsed.path.ifEmpty { "/" }
        if (parsed.hasQuery) path += "?" + parsed.query
        if (parsed.hasFragment) path += "#" + parsed.fragment
        return path
    }

    /** The health address of a server: any HTTP answer from it means reachable. */
    fun healthUrl(base: String): String? = serverPageUrl(base, "/api/system/version")

    /** True when [url] is the signed-in page of the server ("/" or "/h5"), not a login or pairing page. */
    fun isSignedInPage(url: String?, server: String): Boolean {
        if (url == null || !sameOrigin(url, server)) return false
        val parsed = parse(url) ?: return false
        val path = parsed.path.ifEmpty { "/" }
        return path == "/" || path == "/h5"
    }
}
