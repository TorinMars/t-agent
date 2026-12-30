package local.tagent.android.browser.core

import java.net.IDN
import java.net.URI

// What the address bar and links from other apps may load. The same rules as main/tab-model.js and main/links.js of the desktop app.

private const val MAX_INPUT = 8192
private val CONTROL = Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]")
private val SPACE = Regex("\\s")
private val SCHEME = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):")
private val HOST_PORT = Regex("^[^/?#\\s:@]+:\\d{1,5}(?:[/?#]|$)")
private val IPV4 = Regex("^(?:\\d{1,3}\\.){3}\\d{1,3}$")
private val DOMAIN = Regex("^(?:[\\p{L}\\p{N}_](?:[\\p{L}\\p{N}_-]{0,61}[\\p{L}\\p{N}_])?\\.)+(?:\\p{L}{2,}|xn--[a-z0-9-]{2,})\\.?$")
const val ABOUT_BLANK = "about:blank"

/** An address to load; [search] says that the typed text became a search. */
data class Target(val url: String, val search: Boolean)

/** True for an http or https address with a host. Pages, links and redirects of a tab load nothing else (about:blank aside). */
fun isWebUrl(value: String): Boolean {
    val match = SCHEME.find(value) ?: return false
    val scheme = match.groupValues[1].lowercase()
    if (scheme != "http" && scheme != "https") return false
    val rest = value.substring(match.value.length)
    if (!rest.startsWith("//")) return false
    return authorityOf(rest.substring(2)).isNotEmpty()
}

private fun authorityOf(text: String) = text.split('/', '\\', '?', '#', limit = 2)[0]

/** The typed text of the address bar: null for nothing to do, a blocked scheme included. A word or a phrase becomes a search, a host becomes https. */
fun addressFor(input: String, searchTemplate: String): Target? {
    val text = input.trim()
    if (text.isEmpty() || text.length > MAX_INPUT || CONTROL.containsMatchIn(text)) return null
    if (SPACE.containsMatchIn(text)) return Target(searchAddress(searchTemplate, text), true)
    val scheme = SCHEME.find(text)
    if (scheme != null && !HOST_PORT.containsMatchIn(text)) {
        if (text.equals(ABOUT_BLANK, ignoreCase = true)) return Target(ABOUT_BLANK, false)
        return if (isWebUrl(text)) Target(text, false) else null
    }
    val host = hostOfInput(text)
    if (host != null) {
        val local = host.startsWith("[") || IPV4.matches(host) || host.equals("localhost", true) || host.endsWith(".localhost", true)
        val url = (if (local) "http://" else "https://") + text
        if (isWebUrl(url)) return Target(url, false)
    }
    return Target(searchAddress(searchTemplate, text), true)
}

private fun hostOfInput(text: String): String? {
    val authority = authorityOf(text)
    if (authority.contains('@')) return null
    if (authority.startsWith("[")) return Regex("^(\\[[0-9a-fA-F:.]+])(?::\\d{1,5})?$").find(authority)?.groupValues?.get(1)
    val host = Regex("^([^:]+)(?::\\d{1,5})?$").find(authority)?.groupValues?.get(1) ?: return null
    return host.takeIf { it.equals("localhost", true) || IPV4.matches(it) || DOMAIN.matches(it) }
}

/** A link from another app: an absolute http or https address of a sane length without control characters, else null. */
fun externalLink(value: String?): String? {
    val text = value?.trim() ?: return null
    if (text.isEmpty() || text.length > MAX_INPUT || CONTROL.containsMatchIn(text) || !isWebUrl(text)) return null
    return text
}

/** "host" and the path with query and fragment, for showing. The host is in its readable form. */
fun displayParts(url: String): Pair<String, String> {
    if (!isWebUrl(url)) return Pair(url, "")
    val after = url.substringAfter("//")
    val authority = authorityOf(after)
    val rest = after.substring(authority.length).let { if (it == "/") "" else it }
    val host = authority.substringAfterLast('@').removePrefix("www.")
    return Pair(runCatching { IDN.toUnicode(host) }.getOrDefault(host), rest)
}

fun hostOf(url: String): String = if (isWebUrl(url)) displayParts(url).first else ""

/** "scheme://host[:port]" in lower case, or null. Site permissions are kept per origin. */
fun originOf(url: String): String? {
    if (!isWebUrl(url)) return null
    val scheme = url.substringBefore(':').lowercase()
    var authority = authorityOf(url.substringAfter("//")).substringAfterLast('@').lowercase()
    authority = authority.removeSuffix(if (scheme == "https") ":443" else ":80")
    return "$scheme://$authority"
}

/** True when both addresses are the same page apart from the fragment. */
fun samePage(a: String, b: String): Boolean = a.substringBefore('#') == b.substringBefore('#')

fun encodedUri(url: String): URI? = runCatching { URI(url) }.getOrNull()
