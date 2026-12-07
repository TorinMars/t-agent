package local.tagent.android.core

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Base64

// The pairing link `t-agent://pair?d=<base64url JSON>` that a QR code or a copied link carries (the contract with
// services/app-pairing.js and apps/ios/TAgent/Pairing.swift). Everything that comes from a QR code or a link is untrusted:
// every field is checked and anything unexpected is refused with a plain message. The one-time code lives in memory only.

/** Another engine the paired engine knows (it takes over while the first is down). */
data class LinkedEngine(val name: String, val id: String, val urls: List<String>)

data class PairingLink(
    val name: String,
    val id: String,
    val urls: List<String>,
    /** The server path of the page that signs in with the code: "/.../app-pair". */
    val pairPath: String,
    /** The one-time sign-in code. Never saved. */
    val code: String,
    /** Milliseconds since 1970. */
    val expiresAtMs: Double,
    val linked: List<LinkedEngine>,
) {
    fun isExpired(nowMs: Long): Boolean = expiresAtMs <= nowMs

    /** Whole seconds the code still works, never below 0. */
    fun secondsLeft(nowMs: Long): Int = Math.max(0.0, Math.ceil((expiresAtMs - nowMs) / 1000.0)).toInt()
}

sealed class PairingParse {
    data class Success(val link: PairingLink) : PairingParse()
    data class Failure(val message: String) : PairingParse()
}

object Pairing {
    const val EXPIRED_MESSAGE = "This code has expired. Make a new one on your computer."
    const val MAX_LINK_LENGTH = 4096
    private const val PREFIX = "t-agent://pair?"

    /**
     * Parses and validates a pairing link. Strict: a wrong version, a bad field or an unknown shape is a failure with a short reason.
     * An expired code still parses (the caller says it has expired, see [PairingLink.isExpired]).
     */
    fun parse(text: String): PairingParse {
        fun fail(message: String) = PairingParse.Failure(message)
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return fail("This is not a T-Agent pairing link.")
        if (trimmed.length > MAX_LINK_LENGTH) return fail("This pairing link is too long.")
        val lower = trimmed.lowercase()
        if (!lower.startsWith("t-agent:")) return fail("This is not a T-Agent pairing link.")
        if (!lower.startsWith(PREFIX)) return fail("This T-Agent link is not a pairing link.")

        var query = trimmed.substring(PREFIX.length)
        val hash = query.indexOf('#')
        if (hash >= 0) query = query.substring(0, hash)
        var data: String? = null
        for (part in query.split('&')) {
            if (part.isEmpty()) continue
            val equals = part.indexOf('=')
            if (equals < 0 || part.substring(0, equals) != "d") continue
            if (data != null) return fail("This pairing link is damaged.")
            data = part.substring(equals + 1)
        }
        val encoded = data
        if (encoded.isNullOrEmpty()) return fail("This pairing link is damaged.")
        val bytes = decodeBase64Url(encoded) ?: return fail("This pairing link is damaged.")
        val json = try {
            val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (e: java.nio.charset.CharacterCodingException) {
            return fail("This pairing link is damaged.")
        }
        val parsed = try {
            Json.parse(json)
        } catch (e: JsonException) {
            return fail("This pairing link is damaged.")
        }
        @Suppress("UNCHECKED_CAST")
        val obj = parsed as? Map<String, Any?> ?: return fail("This pairing link is damaged.")

        val version = obj["v"]
        if (version !is Double || version != 1.0) {
            return fail("This pairing link is from a different version of T-Agent. Update the app or the server.")
        }
        val name = cleanName(obj["name"]) ?: return fail("The pairing link has no valid engine name.")
        val id = cleanEngineId(obj["id"]) ?: return fail("The pairing link has no valid engine id.")
        val rawUrls = obj["urls"] as? List<*>
        if (rawUrls == null || rawUrls.isEmpty() || rawUrls.size > 6) return fail("The pairing link needs one to six addresses.")
        val urls = ArrayList<String>()
        for (item in rawUrls) {
            val url = (item as? String)?.let { Urls.validatedBase(it) } ?: return fail("The pairing link has an address that is not valid.")
            if (!urls.contains(url)) urls.add(url)
        }
        val pair = obj["pair"] as? String
        if (pair == null || !isValidPairPath(pair)) return fail("The pairing link has no valid sign-in path.")
        val code = obj["code"] as? String
        if (code == null || !isValidCode(code)) return fail("The pairing link has no valid sign-in code.")
        val expiry = obj["exp"]
        if (expiry !is Double || expiry.isNaN() || expiry.isInfinite()) return fail("The pairing link has no valid expiry time.")

        val linked = ArrayList<LinkedEngine>()
        val rawLinked = obj["linked"]
        if (rawLinked != null) {
            val entries = rawLinked as? List<*>
            if (entries == null || entries.size > 4) return fail("The pairing link lists too many other engines.")
            for (entry in entries) {
                val item = entry as? Map<*, *> ?: return fail("The pairing link has an other engine that is not valid.")
                val linkedName = cleanName(item["name"])
                val linkedId = cleanEngineId(item["id"])
                val linkedUrls = item["urls"] as? List<*>
                if (linkedName == null || linkedId == null || linkedUrls == null || linkedUrls.size > 6) {
                    return fail("The pairing link has an other engine that is not valid.")
                }
                val good = ArrayList<String>()
                for (value in linkedUrls) {
                    val url = (value as? String)?.let { Urls.validatedBase(it) }
                    if (url != null && !good.contains(url)) good.add(url)
                }
                // An entry without a usable address is of no use: leave it out.
                if (good.isNotEmpty()) linked.add(LinkedEngine(linkedName, linkedId, good))
            }
        }
        return PairingParse.Success(PairingLink(name, id, urls, pair, code, expiry, linked))
    }

    /** The address that signs in: `<base><pair>#code=<code>`. The code travels in the fragment, so it is never sent to the server in a request line. */
    fun loadUrl(base: String, link: PairingLink): String {
        var root = base
        while (root.endsWith("/")) root = root.dropLast(1)
        return root + link.pairPath + "#code=" + link.code
    }

    /** "4:07" for the live countdown. */
    fun formatCountdown(seconds: Int): String {
        val s = Math.max(0, seconds)
        return "${s / 60}:" + (if (s % 60 < 10) "0" else "") + "${s % 60}"
    }

    /** "<n> addresses · works once, m:ss left" or "1 address". */
    fun detailLine(link: PairingLink, nowMs: Long): String {
        val count = link.urls.size
        val addresses = if (count == 1) "1 address" else "$count addresses"
        return "$addresses · works once, ${formatCountdown(link.secondsLeft(nowMs))} left"
    }

    // ---- Fields ----

    /** A name of 1 to 80 characters without control characters (surrounding spaces are removed). */
    fun cleanName(value: Any?): String? {
        val text = (value as? String)?.trim { it == ' ' || it == '\t' || Character.isSpaceChar(it) } ?: return null
        if (text.isEmpty() || text.codePointCount(0, text.length) > 80 || Urls.hasUnsafeCharacters(text)) return null
        return text
    }

    fun isValidEngineId(text: String): Boolean =
        text.isNotEmpty() && text.length <= 64 && text.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '-' }

    fun cleanEngineId(value: Any?): String? = (value as? String)?.takeIf { isValidEngineId(it) }

    private fun isBase64UrlChar(ch: Char) = ch in '0'..'9' || ch in 'A'..'Z' || ch in 'a'..'z' || ch == '-' || ch == '_'

    /** 43 base64url characters (32 random bytes). */
    fun isValidCode(text: String): Boolean = text.length == 43 && text.all { isBase64UrlChar(it) }

    /** "/..../app-pair": starts with "/", ends with "/app-pair", at most 200 characters of `[A-Za-z0-9._~/-]`, no ".." and no "//". */
    fun isValidPairPath(text: String): Boolean {
        if (text.length < "/app-pair".length || text.length > 200 || !text.startsWith("/") || !text.endsWith("/app-pair")) return false
        if (text.contains("..") || text.contains("//")) return false
        return text.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '-' || it == '.' || it == '~' || it == '/' }
    }

    fun decodeBase64Url(text: String): ByteArray? {
        if (text.isEmpty() || !text.all { isBase64UrlChar(it) } || text.length % 4 == 1) return null
        return try {
            Base64.getUrlDecoder().decode(text)
        } catch (e: IllegalArgumentException) {
            null
        }
    }
}
