package local.tagent.android.core

// The crash record of the app ("The crash recorder" in docs/design/android-app.md): the VPN log event `crash` made from an uncaught exception or from the system's
// record of how the app's process ended (ApplicationExitInfo). Pure, no android.* import: covered by CrashReportTest. The file, the handler and the upload are in
// CrashRecord.kt. Privacy: the text is cut, a URL loses its query string and a value after cookie, token, secret, password or authorization is hidden.

object CrashReport {
    const val MESSAGE_CHARS = 300
    /** The size bound of the whole text of the cause chain. */
    const val STACK_CHARS = 8000
    /** The most throwables kept of one crash: the cause chain first, then what was suppressed. */
    const val MAX_THROWABLES = 8
    /** Frames kept per throwable: the outer one, a cause in the middle of the chain, the root cause (always kept, with the most), a suppressed one. */
    const val OUTER_FRAMES = 16
    const val CAUSE_FRAMES = 8
    const val ROOT_FRAMES = 16
    const val SUPPRESSED_FRAMES = 4
    const val TRACE_CHARS = 4096
    const val THREAD_CHARS = 60
    const val OS_CHARS = 40
    /** The reasons of the system's exit record that are kept (the words of the Android side, see CrashRecord.kt). */
    val EXIT_REASONS = setOf("crash", "crash-native", "anr")
    /** An exit with reason crash counts as seen by the handler when the handler's record is at most this old (before it) or this much after it. */
    const val HANDLER_BEFORE_MS = 15_000L
    const val HANDLER_AFTER_MS = 2_000L

    private val QUERY = Regex("""(https?://[^\s?#"')]+)[?#]\S*""")
    private val SECRET = Regex("""(?i)\b(cookie|token|secret|password|passwd|authorization|bearer|session)\b(\s*[=:]\s*)\S+""")

    /** [text] without the parts that could be secret. */
    fun redact(text: String): String = SECRET.replace(QUERY.replace(text) { it.groupValues[1] }) { it.groupValues[1] + it.groupValues[2] + "<hidden>" }

    /** One throwable of the chain: its header prefix ("" for the outer one, "Caused by: ", "Suppressed: "), the throwable and the frames it keeps at most. */
    private class Part(val prefix: String, val error: Throwable, var frames: Int, val root: Boolean)

    /** Every throwable of [error]: the cause chain (cycle-safe) then the suppressed ones of each, at most [MAX_THROWABLES], the root cause among them always. */
    private fun parts(error: Throwable): List<Part> {
        val seen = java.util.IdentityHashMap<Throwable, Boolean>()
        val chain = ArrayList<Throwable>()
        var current: Throwable? = error
        while (current != null && !seen.containsKey(current) && chain.size < MAX_THROWABLES) {
            seen[current] = true
            chain.add(current)
            current = current.cause
        }
        val out = ArrayList<Part>()
        chain.forEachIndexed { index, item ->
            val root = index == chain.lastIndex
            out += Part(if (index == 0) "" else "Caused by: ", item, if (index == 0 && !root) OUTER_FRAMES else if (root) ROOT_FRAMES else CAUSE_FRAMES, root)
        }
        for (item in chain) {
            val suppressed = try { item.suppressed } catch (e: Throwable) { emptyArray() }
            for (other in suppressed) {
                if (out.size >= MAX_THROWABLES) break
                if (seen.containsKey(other)) continue
                seen[other] = true
                out += Part("Suppressed: ", other, SUPPRESSED_FRAMES, false)
            }
        }
        return out
    }

    private fun render(parts: List<Part>, messageChars: Int): String {
        val out = StringBuilder()
        for (part in parts) {
            out.append(part.prefix).append(part.error.javaClass.name).append(": ").append(redact(part.error.message.orEmpty().take(messageChars))).append('\n')
            val frames = part.error.stackTrace
            for (frame in frames.take(part.frames)) out.append("  at ").append(frame.toString()).append('\n')
            if (frames.size > part.frames) out.append("  ... ").append(frames.size - part.frames).append(" more\n")
        }
        return out.toString()
    }

    /**
     * The trace of [error]: every throwable of its cause chain and its suppressed ones with a class, a message cut to [MESSAGE_CHARS] and the first frames
     * (the outer one and the root cause the most), redacted and at most [STACK_CHARS] characters. When the text is too long the frames shrink step by step
     * (the root cause keeps at least six), then the suppressed ones and the middle causes go, so the root cause is never cut off.
     */
    fun stackText(error: Throwable): String {
        var parts = parts(error)
        var messageChars = MESSAGE_CHARS
        var text = render(parts, messageChars)
        val steps = listOf(0.5, 0.25)
        for (scale in steps) {
            if (text.length <= STACK_CHARS) break
            for (part in parts) part.frames = maxOf(if (part.root) 6 else if (part.prefix.isEmpty()) 3 else 2, (part.frames * scale).toInt())
            text = render(parts, messageChars)
        }
        if (text.length > STACK_CHARS) {
            parts = parts.filter { it.prefix != "Suppressed: " }
            messageChars = 120
            text = render(parts, messageChars)
        }
        if (text.length > STACK_CHARS) {
            parts = parts.filter { it.prefix.isEmpty() || it.root }
            for (part in parts) part.frames = if (part.root) 6 else 3
            text = render(parts, messageChars)
        }
        return if (text.length <= STACK_CHARS) text else text.take(STACK_CHARS)
    }

    /** The class of the root cause of [error] (the last of its cause chain). */
    fun rootClass(error: Throwable): String {
        val seen = java.util.IdentityHashMap<Throwable, Boolean>()
        var current = error
        while (true) {
            seen[current] = true
            val next = current.cause ?: break
            if (seen.containsKey(next)) break
            current = next
        }
        return current.javaClass.name
    }

    /** The class name without its package: `java.lang.IllegalStateException` becomes `IllegalStateException`. */
    fun shortName(className: String): String = className.substringAfterLast('.')

    /** The Android version of the phone as one short word: `14 (34)` (release and SDK number). */
    fun osText(release: String?, sdk: Int): String = "${release.orEmpty().take(OS_CHARS - 8)} ($sdk)".trim()

    /** The uncaught exception [error] of [thread] in the app [version] ([versionCode]) on the Android [os], at [atMs]. */
    fun crash(atMs: Long, thread: String, version: String, error: Throwable, versionCode: Int = 0, os: String = ""): VpnLogEvents.Event = VpnLogEvents.Event(
        atMs, "crash",
        VpnLogEvents.clean(linkedMapOf(
            "source" to "handler", "thread" to thread.take(THREAD_CHARS), "app" to version, "code" to versionCode.takeIf { it > 0 }, "os" to os.takeIf { it.isNotEmpty() },
            "exc" to error.javaClass.name, "root" to rootClass(error),
            "msg" to redact(error.message.orEmpty().take(MESSAGE_CHARS)), "stack" to stackText(error),
        )),
    )

    /** What the recorder can still write when [crash] itself failed (an exhausted stack or memory): only the class and the message, no trace. */
    fun minimal(atMs: Long, thread: String, version: String, error: Throwable): VpnLogEvents.Event = VpnLogEvents.Event(
        atMs, "crash",
        VpnLogEvents.clean(linkedMapOf("source" to "handler", "thread" to thread.take(THREAD_CHARS), "app" to version, "exc" to error.javaClass.name, "msg" to error.message.orEmpty().take(120))),
    )

    /** The last crash of the app as the About screen shows it. */
    data class Last(val atMs: Long, val app: String, val root: String)

    /** Whether an exit with reason crash at [exitMs] has a record of the handler among [handlerTimes] (the times of the handler's own records). */
    fun handled(exitMs: Long, handlerTimes: List<Long>): Boolean = handlerTimes.any { it >= exitMs - HANDLER_BEFORE_MS && it <= exitMs + HANDLER_AFTER_MS }

    /** One entry of the system's record of how a process ended. [reason] is one of [EXIT_REASONS] (or another word, which is not kept). */
    data class Exit(val atMs: Long, val reason: String, val description: String?, val trace: String?)

    /** The entries to send: a kept reason, newer than [lastSentMs], the oldest first. */
    fun newExits(exits: List<Exit>, lastSentMs: Long): List<Exit> = exits.filter { it.reason in EXIT_REASONS && it.atMs > lastSentMs }.sortedBy { it.atMs }

    /** The event of an exit; [bare]: an exit with reason crash for which the handler left no record (the crash recorder did not see it). */
    fun exitEvent(exit: Exit, version: String, versionCode: Int = 0, os: String = "", bare: Boolean? = null): VpnLogEvents.Event {
        val fields = linkedMapOf<String, Any?>(
            "source" to "exit", "app" to version, "code" to versionCode.takeIf { it > 0 }, "os" to os.takeIf { it.isNotEmpty() }, "reason" to exit.reason,
            "description" to exit.description?.let { redact(it.take(MESSAGE_CHARS)) }, "bare" to bare,
        )
        if (exit.reason != "crash") fields["trace"] = exit.trace?.let { redact(it.take(TRACE_CHARS)) }
        return VpnLogEvents.Event(exit.atMs, "crash", VpnLogEvents.clean(fields))
    }
}
