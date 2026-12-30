package local.tagent.android.keyboard.core

// What the keyboard's line quotes from a speech service that refused: its own code and reason, so that refusals that share a sentence can be told
// apart. It is only drawn on screen. No address, token or key is ever part of it, whatever the service writes. No android.* import.

private const val REASON_MAX = 80

private val PRIVATE = listOf(
    // Addresses: with a scheme, a host with a path or a query, and numbers.
    Regex("[A-Za-z][A-Za-z0-9+.-]*://\\S*"),
    Regex("[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+[/?:]\\S*"),
    Regex("\\b\\d{1,3}(\\.\\d{1,3}){3}\\b"),
    // Named values and the providers' kinds of key.
    Regex("bearer\\s+\\S+", RegexOption.IGNORE_CASE),
    Regex("(secret[_-]?(id|key)|signature|token|api[_-]?key|authorization|bearer|app[_-]?id)\\s*([=:]\\s*|\\s+(?=\\S*\\d))\\S+", RegexOption.IGNORE_CASE),
    Regex("(AKID|sk-)[A-Za-z0-9_*-]+"),
    // Anything else that looks like one: a long run with a digit in it, or a very long one.
    Regex("(?=[A-Za-z+/=_%-]*\\d)[A-Za-z0-9+/=_%-]{16,}"),
    Regex("[A-Za-z0-9+/=_%-]{32,}"),
)

private fun clean(text: String, secrets: List<String>): String {
    var out = text.take(1000)
    for (secret in secrets) if (secret.length >= 4) out = out.replace(secret, "\u2026")
    for (pattern in PRIVATE) out = pattern.replace(out, "\u2026")
    return out.replace(Regex("\\s+"), " ").trim()
}

/** "Tencent 4004: <reason>". [secrets] are the connection's own address and token. */
fun serviceNote(config: SpeechConfig, code: String, reason: String): String {
    val secrets = listOf(config.url, config.token, config.address) + config.url.substringAfter('?', "").split('&').map { it.substringAfter('=', "") }
    val name = if (config.tencent) "Tencent" else "Bailian"
    val number = clean(code.take(48), secrets)
    val words = clean(reason, secrets).let { if (it.length > REASON_MAX) it.take(REASON_MAX).trimEnd() + "\u2026" else it }
    return name + (if (number.isEmpty()) "" else " $number") + (if (words.isEmpty()) "" else ": $words")
}
