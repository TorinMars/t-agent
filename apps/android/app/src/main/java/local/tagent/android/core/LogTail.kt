package local.tagent.android.core

/** The last lines of the core's log file, for the log view of the VPN screen: the file can be large, so only its end is read and cut at whole lines. */
object LogTail {
    const val MAX_LINES = 200
    const val MAX_BYTES = 32 * 1024

    /** The last [lines] lines of `text` (without empty lines and the colour codes of the core); `text` may begin in the middle of a line when it is a file's end, so a leading partial line is dropped when `partialStart`. */
    fun lines(text: String, lines: Int = MAX_LINES, partialStart: Boolean = false): List<String> {
        val all = text.replace(ANSI, "").split('\n').map { it.trimEnd('\r') }
        val whole = if (partialStart && all.size > 1) all.drop(1) else all
        return whole.filter { it.isNotBlank() }.takeLast(lines).map { if (it.length > 400) it.take(400) + "..." else it }
    }

    /**
     * Whether the end of the core's log says it is downloading its geo databases (a first start, or one after the files were removed): mihomo writes
     * "Can't find MMDB, start download" and "Download GeoSite.dat finish" (and the same for GeoIP.dat and ASN.mmdb; one may follow another) and answers its
     * controller only after them, so the service waits longer then. A line that says a download failed ends the longer wait.
     */
    fun downloading(text: String): Boolean {
        val last = lines(text, 20).lastOrNull { DOWNLOAD.containsMatchIn(it) || DOWNLOAD_FAILED.containsMatchIn(it) } ?: return false
        return !DOWNLOAD_FAILED.containsMatchIn(last)
    }

    private val DOWNLOAD = Regex("start download|remove and download|download \\S+ finish", RegexOption.IGNORE_CASE)
    private val DOWNLOAD_FAILED = Regex("download\\S* (failed|error)|can't download|fatal", RegexOption.IGNORE_CASE)

    /**
     * A line the app adds to the core's log (its side of "The protect socket" in docs/design/android-vpn.md), in the core's own format so the log reads as one:
     * `time="<iso time>" level=<level> msg="app: <message>"`.
     */
    fun appLine(level: String, message: String, time: String): String {
        val text = ("app: " + message).replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ")
        return "time=\"$time\" level=$level msg=\"$text\"\n"
    }

    private val ANSI = Regex("\u001B\\[[0-9;]*[A-Za-z]")
}
