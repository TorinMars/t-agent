package local.tagent.android.core

// Where the learned words may be sent ("Transport" in docs/design/input-privacy.md): HTTPS, this phone itself, or the private network. No android.* import.

object WordsTransport {
    /** The private network's subnet when the phone has not been told another one (lib/mesh-net.js). */
    const val DEFAULT_SUBNET = "10.8.8.0/24"

    fun allowed(url: String, subnet: String?): Boolean {
        val uri = try { java.net.URI(url) } catch (e: Exception) { return false }
        val host = uri.host?.lowercase() ?: return false
        return when (uri.scheme?.lowercase()) {
            "https" -> true
            "http" -> host == "localhost" || host == "[::1]" || inside(host, "127.0.0.0/8") || inside(host, subnet ?: DEFAULT_SUBNET)
            else -> false
        }
    }

    private fun address(text: String): Long? {
        val parts = text.split('.')
        if (parts.size != 4) return null
        return parts.fold(0L) { total, part -> total * 256 + (part.toIntOrNull()?.takeIf { it in 0..255 && part.all(Char::isDigit) } ?: return null) }
    }

    private fun inside(host: String, network: String): Boolean {
        val (base, bits) = network.split('/').takeIf { it.size == 2 } ?: return false
        val start = address(base) ?: return false
        val prefix = bits.toIntOrNull()?.takeIf { it in 8..32 } ?: return false
        val at = address(host) ?: return false
        return at shr (32 - prefix) == start shr (32 - prefix)
    }
}
