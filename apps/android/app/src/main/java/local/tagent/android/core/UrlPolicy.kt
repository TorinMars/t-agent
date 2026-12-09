package local.tagent.android.core

// Which addresses stay in the web view and which open in the system browser, who may talk to the app from the page, the camera and
// microphone rule, and download names. Pure Kotlin (no android.*), covered by the unit tests.

enum class NavigationDecision {
    /** Load it in the web view. */
    ALLOW,

    /** Cancel it here and hand the address to the system (browser, mail, phone, messages). */
    OPEN_EXTERNALLY,

    /** Cancel it. */
    CANCEL,
}

enum class HapticStyle { LIGHT, MEDIUM, STRONG }

/** What the page can ask of the app (`window.<name>.postMessage(body)`). */
sealed class PageMessage {
    data class Open(val url: String) : PageMessage()
    data class Haptic(val style: HapticStyle) : PageMessage()
    object HideKeyboard : PageMessage()
    object AppSettings : PageMessage()
    /** The page's mouse handle moved (null: it is hidden): the system's edge swipe leaves that place to the page. */
    data class GestureArea(val rect: GestureRect?) : PageMessage()
    /**
     * The page shows a terminal (`terminal`) in `box` (CSS px of the page; null from a page that says only "terminal") or none: the floating ball's
     * wheel scrolls the terminal through the page, and its mouse gives the page the button when it is pressed inside the box.
     */
    data class Ball(val terminal: Boolean, val box: TerminalBox? = null) : PageMessage()
    /** The text the page copied with the floating ball's mouse, for the app to put on the clipboard (FloatBallHub's CopyGate decides). */
    data class Copy(val text: String) : PageMessage()
    /** The page asks for the floating ball's picture of "Send to T-Agent" by its single-use id (ShotHandoff); the answer goes back on this listener. */
    data class Shot(val id: String) : PageMessage()
}

object UrlPolicy {
    const val MESSAGE_OPEN = "tagentOpen"
    const val MESSAGE_HAPTIC = "tagentHaptic"
    const val MESSAGE_KEYBOARD = "tagentKeyboard"
    const val MESSAGE_APP = "tagentApp"
    const val MESSAGE_GESTURE = "tagentGesture"
    const val MESSAGE_BALL = "tagentBall"
    const val MESSAGE_COPY = "tagentCopy"
    const val MESSAGE_SHOT = "tagentShot"
    val MESSAGE_NAMES = listOf(MESSAGE_OPEN, MESSAGE_HAPTIC, MESSAGE_KEYBOARD, MESSAGE_APP, MESSAGE_GESTURE, MESSAGE_BALL, MESSAGE_COPY, MESSAGE_SHOT)
    const val MAX_OPEN_LENGTH = 4096

    /**
     * What to do with a navigation. [mainFrame] is false for an iframe; [newWindow] is true for target=_blank and window.open
     * (the app never opens a second web view).
     * - http(s) of the server's own origin loads in place; as a new window it opens in the browser.
     * - http(s) of another origin opens in the browser from the main frame or a new window; an iframe loads it in place.
     * - about:blank, about:srcdoc and blob: load in place (never as a new window); data: only in an iframe.
     * - mailto:, tel: and sms: go to their app from the main frame or a new window; everything else is cancelled
     *   (file:, javascript:, intent:, t-agent: and unknown schemes).
     */
    fun navigationDecision(url: String?, server: String, mainFrame: Boolean, newWindow: Boolean): NavigationDecision {
        if (url == null) return NavigationDecision.CANCEL
        val scheme = Urls.schemeOf(url) ?: return NavigationDecision.CANCEL
        return when (scheme) {
            "about" -> {
                val lower = url.lowercase()
                if (!newWindow && (lower == "about:blank" || lower == "about:srcdoc")) NavigationDecision.ALLOW else NavigationDecision.CANCEL
            }
            "http", "https" -> when {
                newWindow -> NavigationDecision.OPEN_EXTERNALLY
                Urls.sameOrigin(url, server) -> NavigationDecision.ALLOW
                mainFrame -> NavigationDecision.OPEN_EXTERNALLY
                else -> NavigationDecision.ALLOW
            }
            "blob" -> if (newWindow) NavigationDecision.CANCEL else NavigationDecision.ALLOW
            "data" -> if (newWindow || mainFrame) NavigationDecision.CANCEL else NavigationDecision.ALLOW
            "mailto", "tel", "sms" -> if (mainFrame || newWindow) NavigationDecision.OPEN_EXTERNALLY else NavigationDecision.CANCEL
            else -> NavigationDecision.CANCEL
        }
    }

    /**
     * Checks one message of the page. Only the main frame of the server's own origin may send; the body must be exactly what the listener
     * expects. `tagentOpen` takes an http(s) address (at most 4096 characters, with a host, no user or password, no spaces or control
     * characters); `tagentGesture` takes "none" or "x,y,width,height" (GestureRect.parse); `tagentBall` takes "none", "terminal" or the terminal's box "x,y,width,height" (TerminalBox.parse); `tagentCopy` takes a text of 1 to
     * CopyGate.MAX_CHARS characters; `tagentShot` takes a picture's id (32 hex digits, ShotHandoff.ID); the others take a fixed word. Anything else is null and nothing happens.
     */
    fun pageMessage(name: String, body: String?, isMainFrame: Boolean, sourceOrigin: String, server: String): PageMessage? {
        if (!isMainFrame || body == null || !Urls.sameOrigin(sourceOrigin, server)) return null
        return when (name) {
            MESSAGE_OPEN -> {
                if (body.isEmpty() || body.length > MAX_OPEN_LENGTH || body.any { it.code <= 0x20 || it.code == 0x7F }) return null
                val parsed = Urls.parse(body) ?: return null
                if (parsed.hasUserInfo) return null
                PageMessage.Open(body)
            }
            MESSAGE_HAPTIC -> when (body) {
                "light" -> PageMessage.Haptic(HapticStyle.LIGHT)
                "medium" -> PageMessage.Haptic(HapticStyle.MEDIUM)
                "strong" -> PageMessage.Haptic(HapticStyle.STRONG)
                else -> null
            }
            MESSAGE_KEYBOARD -> if (body == "hide") PageMessage.HideKeyboard else null
            MESSAGE_APP -> if (body == "settings") PageMessage.AppSettings else null
            MESSAGE_GESTURE -> if (body == "none") PageMessage.GestureArea(null) else GestureRect.parse(body)?.let { PageMessage.GestureArea(it) }
            MESSAGE_BALL -> when (body) {
                "terminal" -> PageMessage.Ball(true)
                "none" -> PageMessage.Ball(false)
                else -> TerminalBox.parse(body)?.let { PageMessage.Ball(true, it) }
            }
            MESSAGE_COPY -> if (body.isEmpty() || body.length > CopyGate.MAX_CHARS) null else PageMessage.Copy(body)
            MESSAGE_SHOT -> if (ShotHandoff.ID.matches(body)) PageMessage.Shot(body) else null
            else -> null
        }
    }

    /** The microphone and camera prompt of a page: granted only for the server's own origin. */
    fun grantsMediaCapture(origin: String, server: String): Boolean = Urls.sameOrigin(origin, server)

    /**
     * A file name for a download: the last part of the suggested name, without control characters, colons, backslashes or characters a
     * file system refuses, without a leading dot, at most 200 characters; "download" when nothing is left.
     */
    fun safeDownloadName(suggested: String?): String {
        var name = (suggested ?: "").substringAfterLast('/')
        name = name.map { ch ->
            if (ch.code < 0x20 || ch.code == 0x7F || ch == ':' || ch == '\\' || ch == '*' || ch == '?' || ch == '"' || ch == '<' || ch == '>' || ch == '|') '_' else ch
        }.joinToString("")
        name = name.trim().trimStart('.').trim()
        if (name.length > 200) {
            val dot = name.lastIndexOf('.')
            val ext = if (dot >= 0) name.substring(dot + 1) else ""
            name = if (ext.isEmpty() || ext.length > 16) name.take(200) else name.take(199 - ext.length) + "." + ext
        }
        return name.ifEmpty { "download" }
    }
}
