package local.tagent.android.browser.core

import java.net.URLDecoder

// Names of downloads. The same rules as main/downloads.js and main/download-types.js of the desktop app.

/** A name that is safe in the Downloads folder: no folders, no control characters, not empty, not hidden, not too long. */
fun safeName(name: String): String {
    var text = name.substringAfterLast('/').substringAfterLast('\\')
        .replace(Regex("[\\u0000-\\u001f\\u007f/\\\\:\\u202a-\\u202e\\u2066-\\u2069]"), "_").trim()
    text = text.trimStart('.').trim()
    if (text.isEmpty()) text = "download"
    if (text.length > 200) {
        val ext = extensionOf(text).take(20)
        text = text.substring(0, 200 - ext.length - 1) + "." + ext
    }
    return text
}

fun extensionOf(name: String): String = name.substringAfterLast('.', "")

private val NEVER_OPENED = setOf(
    "app", "pkg", "mpkg", "exe", "msi", "msp", "apk", "apks", "xapk", "apkm", "ipa", "deb", "rpm", "jar", "dex", "dmg", "iso", "img",
    "command", "tool", "sh", "bash", "zsh", "scpt", "py", "pyc", "rb", "pl", "php", "js", "mjs", "cjs", "vbs", "ps1", "bat", "cmd", "com", "scr", "hta", "reg", "lnk", "jnlp",
    "webloc", "url", "desktop", "mobileconfig", "so", "dll", "crx", "xpi",
    "docm", "dotm", "xlsm", "xltm", "xlam", "pptm", "potm", "ppam",
    "zip", "tar", "gz", "tgz", "bz2", "tbz", "xz", "txz", "zst", "7z", "rar", "cpio", "cab", "z", "lz", "lzma", "war", "ear",
)

/** Whether a finished download may be opened from the browser. A file that runs code, installs or unpacks to such a thing is only listed. */
fun mayOpen(name: String): Boolean {
    val clean = name.trimEnd(' ', '.')
    val dot = clean.lastIndexOf('.')
    if (dot <= 0 || dot == clean.length - 1) return false
    return clean.substring(dot + 1).lowercase() !in NEVER_OPENED
}

/** The file name a server or an address proposes, made safe. */
fun fileNameFor(url: String, contentDisposition: String?, extensionForMime: String?): String {
    var name = fromDisposition(contentDisposition)
    if (name.isNullOrBlank() && isWebUrl(url)) {
        val path = url.substringAfter("//").substringBefore('?').substringBefore('#').substringAfter('/', "")
        name = decode(path.trimEnd('/').substringAfterLast('/'))
    }
    var safe = safeName(name.orEmpty())
    if (extensionOf(safe).isEmpty() && !extensionForMime.isNullOrBlank()) safe = "$safe.$extensionForMime"
    return safe
}

private fun decode(text: String): String = runCatching { URLDecoder.decode(text.replace("+", "%2B"), "UTF-8") }.getOrDefault(text)

private fun fromDisposition(header: String?): String? {
    if (header == null) return null
    Regex("filename\\*\\s*=\\s*([\\w-]+)'[^']*'([^;]+)", RegexOption.IGNORE_CASE).find(header)?.let { match ->
        val charset = match.groupValues[1]
        return runCatching { URLDecoder.decode(match.groupValues[2].trim().replace("+", "%2B"), charset) }.getOrNull()
    }
    Regex("filename\\s*=\\s*\"((?:\\\\.|[^\"\\\\])*)\"", RegexOption.IGNORE_CASE).find(header)?.let { return it.groupValues[1].replace("\\\"", "\"") }
    return Regex("filename\\s*=\\s*([^;\\s]+)", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
}
