package local.tagent.android.core

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

// The app-first link of the engine ("App-first links" in docs/design/open-links.md): a program prints `https://<engine>/open?to=<page path>`; on a phone with
// this app, Chrome hands it over as `t-agent://open?to=<page path>` (the intent of the engine's handoff page, routes/open.js). Only the path is used: the app
// loads it on the engine it is signed in to, never an address from the link. [validPath] is the same rule as `validTarget` in lib/open-link.js. No android.*
// import: covered by OpenLinkTest.
object OpenLink {
    const val SCHEME = "t-agent"
    const val HOST = "open"
    const val MAX_PATH = 2048

    /**
     * The page path of a `t-agent://open?to=<encoded path>` link, or null when the link is not that, has no or two `to`, or the path is not a page path of
     * the engine ([validPath]). `to` is percent-decoded once, as the engine's own parser does.
     */
    fun pathOf(link: String?): String? {
        if (link == null) return null
        val prefix = "$SCHEME://$HOST"
        if (link.length <= prefix.length || !link.regionMatches(0, prefix, 0, prefix.length, ignoreCase = true)) return null
        val rest = link.substring(prefix.length)
        if (!rest.startsWith("?")) return null
        val query = rest.substring(1).substringBefore('#')
        var found: String? = null
        for (part in query.split('&')) {
            val name = part.substringBefore('=')
            if (name != "to" || !part.contains('=')) continue
            if (found != null) return null
            found = part.substringAfter('=')
        }
        val decoded = percentDecode(found ?: return null) ?: return null
        return if (validPath(decoded)) decoded else null
    }

    /**
     * A page path of the engine and nothing else: one leading slash (not `//`, not `/\`), printable ASCII only, no backslash, at most 2048 characters, the same
     * after one more round of percent-decoding (no `//`, no control character, no backslash), and not the handoff page itself (a loop).
     */
    fun validPath(path: String?): Boolean {
        if (path == null || path.isEmpty() || path.length > MAX_PATH) return false
        if (path.any { it.code !in 0x21..0x7E } || path.contains('\\')) return false
        if (path[0] != '/' || (path.length > 1 && path[1] == '/')) return false
        val decoded = percentDecode(path) ?: return false
        if (decoded.any { it.code < 0x20 || it.code in 0x7F..0x9F || it == '\\' || it == ' ' || it == ' ' } || decoded.startsWith("//")) return false
        val pathOnly = path.substringBefore('?').substringBefore('#').lowercase()
        return pathOnly != "/open" && pathOnly != "/open/"
    }

    /** `%XX` to bytes read as UTF-8; null for a broken `%`, a raw non-ASCII character, or bytes that are not UTF-8 (JavaScript's decodeURIComponent refuses them too). */
    internal fun percentDecode(text: String): String? {
        val bytes = ByteArrayOutputStream()
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (ch == '%') {
                if (i + 2 >= text.length) return null
                val high = Character.digit(text[i + 1], 16)
                val low = Character.digit(text[i + 2], 16)
                if (high < 0 || low < 0) return null
                bytes.write(high * 16 + low)
                i += 3
            } else {
                // An address is ASCII (anything else is percent-encoded): a raw non-ASCII character is not a link of ours.
                if (ch.code >= 0x80) return null
                bytes.write(ch.code)
                i += 1
            }
        }
        return try {
            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes.toByteArray())).toString()
        } catch (e: java.nio.charset.CharacterCodingException) {
            null
        }
    }
}
