package local.tagent.android.keyboard.core

import java.security.MessageDigest

// Which copied text the keyboard hands to the app for the shared clipboard ("Clipboard auto-send" in docs/design/input.md). No android.* import
// (ClipAutoSendTest). Nothing here logs, and the text is never kept: only a hash in memory and the clip's time.

/** What the keyboard knows of one clip. */
data class CopiedClip(
    /** Null for anything that is not text. */
    val text: String?,
    val label: String?,
    /** Marked as secret by the app that copied it (either spelling of the sensitive extra). */
    val sensitive: Boolean,
    /** Marked as received by this app from the shared clipboard. */
    val received: Boolean,
    /** When it was copied, in milliseconds; 0 when Android does not say. */
    val copiedAt: Long,
)

class ClipAutoSend(private var handledAt: Long = 0L) {
    enum class Decision { SEND, OFF, SENSITIVE, PASSWORD_FIELD, OWN, EMPTY, TOO_LARGE, REPEATED, OLD }

    private var lastHash: String? = null

    /** The time of the newest clip decided about; kept by the caller so that a restart does not send it again. */
    val handled: Long get() = handledAt

    /**
     * [late]: seen when the keyboard was shown, not as it was copied: then only a clip that is new and at most [FRESH_MS] old is sent.
     * [now] in milliseconds. [passwordField]: the field with the cursor is a password field.
     */
    fun decide(clip: CopiedClip, now: Long, enabled: Boolean, passwordField: Boolean, late: Boolean): Decision {
        if (late && (clip.copiedAt <= handledAt || clip.copiedAt <= 0L || now - clip.copiedAt > FRESH_MS)) return Decision.OLD
        // Whatever is decided now, this clip is not looked at again (also with the switch off: turning it on does not send what was copied before).
        if (clip.copiedAt > handledAt) handledAt = clip.copiedAt
        val text = clip.text
        return when {
            !enabled -> Decision.OFF
            clip.sensitive -> Decision.SENSITIVE
            passwordField -> Decision.PASSWORD_FIELD
            clip.received || clip.label == local.tagent.android.core.ClipMarks.LABEL -> Decision.OWN
            text.isNullOrBlank() -> Decision.EMPTY
            text.length > MAX_CHARS -> Decision.TOO_LARGE
            else -> {
                val hash = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
                if (hash == lastHash) Decision.REPEATED else {
                    lastHash = hash
                    Decision.SEND
                }
            }
        }
    }

    companion object {
        const val MAX_CHARS = 200_000
        const val FRESH_MS = 5 * 60 * 1000L
        val SENSITIVE_EXTRAS = listOf("android.content.extra.IS_SENSITIVE", "com.android.clipboard.extra.IS_SENSITIVE")
    }
}
