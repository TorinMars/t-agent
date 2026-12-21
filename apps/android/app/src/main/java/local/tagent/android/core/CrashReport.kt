package local.tagent.android.core

// The crash record of the app ("The crash recorder" in docs/design/android-app.md): the VPN log event `crash` made from an uncaught exception or from the system's
// record of how the app's process ended (ApplicationExitInfo). Pure, no android.* import: covered by CrashReportTest. The file, the handler and the upload are in
// CrashRecord.kt. Privacy: the text is cut, a URL loses its query string and a value after cookie, token, secret, password or authorization is hidden.

object CrashReport {
    const val MESSAGE_CHARS = 300
    const val STACK_FRAMES = 40
    const val STACK_CHARS = 8000
    const val TRACE_CHARS = 4096
    const val THREAD_CHARS = 60
    /** The reasons of the system's exit record that are kept (the words of the Android side, see CrashRecord.kt). */
    val EXIT_REASONS = setOf("crash", "crash-native", "anr")

    private val QUERY = Regex("""(https?://[^\s?#"')]+)[?#]\S*""")
    private val SECRET = Regex("""(?i)\b(cookie|token|secret|password|passwd|authorization|bearer|session)\b(\s*[=:]\s*)\S+""")

    /** [text] without the parts that could be secret. */
    fun redact(text: String): String = SECRET.replace(QUERY.replace(text) { it.groupValues[1] }) { it.groupValues[1] + it.groupValues[2] + "<hidden>" }

    /** The trace of [error] and its causes: at most [STACK_FRAMES] frames and [STACK_CHARS] characters, redacted. */
    fun stackText(error: Throwable): String {
        val out = StringBuilder()
        var frames = 0
        var current: Throwable? = error
        var depth = 0
        while (current != null && depth < 5 && frames < STACK_FRAMES && out.length < STACK_CHARS) {
            out.append(if (depth == 0) "" else "Caused by: ").append(current.javaClass.name).append(": ").append(redact(current.message.orEmpty().take(MESSAGE_CHARS))).append('\n')
            // The exception itself gets three quarters of the frames, so that its causes always have room for theirs.
            val limit = if (depth == 0) STACK_FRAMES * 3 / 4 else STACK_FRAMES
            var own = 0
            for (frame in current.stackTrace) {
                if (frames >= STACK_FRAMES || (own >= limit && depth == 0)) break
                own += 1
                out.append("  at ").append(frame.toString()).append('\n')
                frames += 1
            }
            val next = current.cause
            current = if (next === current) null else next
            depth += 1
        }
        return out.toString().take(STACK_CHARS)
    }

    /** The uncaught exception [error] of [thread] in the app [version], at [atMs]. */
    fun crash(atMs: Long, thread: String, version: String, error: Throwable): VpnLogEvents.Event = VpnLogEvents.Event(
        atMs, "crash",
        VpnLogEvents.clean(linkedMapOf(
            "source" to "handler", "thread" to thread.take(THREAD_CHARS), "app" to version, "exc" to error.javaClass.name,
            "msg" to redact(error.message.orEmpty().take(MESSAGE_CHARS)), "stack" to stackText(error),
        )),
    )

    /** One entry of the system's record of how a process ended. [reason] is one of [EXIT_REASONS] (or another word, which is not kept). */
    data class Exit(val atMs: Long, val reason: String, val description: String?, val trace: String?)

    /** The entries to send: a kept reason, newer than [lastSentMs], the oldest first. */
    fun newExits(exits: List<Exit>, lastSentMs: Long): List<Exit> = exits.filter { it.reason in EXIT_REASONS && it.atMs > lastSentMs }.sortedBy { it.atMs }

    fun exitEvent(exit: Exit, version: String): VpnLogEvents.Event {
        val fields = linkedMapOf<String, Any?>("source" to "exit", "app" to version, "reason" to exit.reason, "description" to exit.description?.let { redact(it.take(MESSAGE_CHARS)) })
        if (exit.reason != "crash") fields["trace"] = exit.trace?.let { redact(it.take(TRACE_CHARS)) }
        return VpnLogEvents.Event(exit.atMs, "crash", VpnLogEvents.clean(fields))
    }
}
