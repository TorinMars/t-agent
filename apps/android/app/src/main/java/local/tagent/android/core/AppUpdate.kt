package local.tagent.android.core

/** A newer app the engine offers: its version, its size in bytes and its SHA-256 (lower-case hex). */
data class UpdateOffer(val version: String, val size: Long, val sha256: String)

/**
 * The pure rules of the app's own updates ("Updates" in docs/design/android-app.md): when to ask the engine, what counts as an update, and when
 * a ready update is installed by itself. The Android side is Updater.kt.
 */
object AppUpdate {
    /** The engine is asked at most this often (and at once from App settings). */
    const val CHECK_INTERVAL_MS = 30 * 60 * 1000L

    /** A ready update is installed by itself once the app has been in the background this long (it restarts the app). */
    const val INSTALL_DELAY_MS = 60 * 1000L

    const val MAX_SIZE = 64L * 1024 * 1024
    private val SHA256 = Regex("^[0-9a-f]{64}$")
    private val VERSION = Regex("^\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$")

    fun infoUrl(base: String): String = base.trimEnd('/') + "/api/system/android-app"

    fun apkUrl(base: String): String = base.trimEnd('/') + "/api/system/android-app/apk"

    /** Whether to ask the engine now: never asked, the interval is over, or the clock went back. */
    fun shouldCheck(lastCheckMs: Long?, nowMs: Long): Boolean =
        lastCheckMs == null || nowMs < lastCheckMs || nowMs - lastCheckMs >= CHECK_INTERVAL_MS

    /**
     * The update in the engine's answer to GET /api/system/android-app, or null: the app must be available, in the engine's X.Y.Z form, newer than `current`, not the
     * version Android refused before (`refused`), with a size of at most 64 MB and a SHA-256 to check the download against.
     */
    fun offer(info: Any?, current: String, refused: String?): UpdateOffer? {
        val map = info as? Map<*, *> ?: return null
        if (map["available"] != true) return null
        val version = map["version"] as? String ?: return null
        if (!VERSION.matches(version) || !VersionCompare.isNewer(version, current) || version == refused) return null
        val size = (map["size"] as? Number)?.toDouble() ?: return null
        if (size < 1 || size > MAX_SIZE || size != Math.floor(size)) return null
        val sha256 = map["sha256"] as? String ?: return null
        if (!SHA256.matches(sha256)) return null
        return UpdateOffer(version, size.toLong(), sha256)
    }
}

/** The page's mouse handle in CSS pixels of the web view: the place the system's edge swipe (Back) must leave to the page. */
data class GestureRect(val x: Int, val y: Int, val width: Int, val height: Int) {
    fun contains(px: Float, py: Float): Boolean = px >= x && px < x + width && py >= y && py < y + height

    companion object {
        /** The largest side the page may ask for (Android itself grants at most 200 dp of each edge). */
        const val MAX_SIDE = 400
        private val FORM = Regex("^(\\d{1,5}),(\\d{1,5}),(\\d{1,5}),(\\d{1,5})$")

        /** "x,y,width,height" in whole CSS pixels; null for anything else. */
        fun parse(body: String): GestureRect? {
            val match = FORM.matchEntire(body) ?: return null
            val (x, y, width, height) = match.destructured.toList().map { it.toInt() }
            if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) return null
            return GestureRect(x, y, width, height)
        }
    }
}

/**
 * Keeps Back from acting on a touch that began on the page's mouse handle. Where Android ignores the app's gesture exclusion (some phone makers'
 * own gestures), a slide from the edge on the handle is taken by the system as Back: it cancels the touch and sends Back when the finger lifts.
 * Back is ignored while such a touch is down, for UP_MS after it ended and for CANCEL_MS after the system took it.
 */
class BackGuard {
    private var down = false
    private var untilMs = 0L

    /** A new touch: `onHandle` when it began on the handle. A touch elsewhere ends the guard. */
    fun touchDown(onHandle: Boolean) {
        down = onHandle
        if (!onHandle) untilMs = 0L
    }

    fun touchUp(nowMs: Long) {
        if (down) untilMs = nowMs + UP_MS
        down = false
    }

    /** The touch was taken away (by the system's gesture). */
    fun touchCancel(nowMs: Long) {
        if (down) untilMs = nowMs + CANCEL_MS
        down = false
    }

    fun blocks(nowMs: Long): Boolean = down || nowMs < untilMs

    companion object {
        const val UP_MS = 400L
        const val CANCEL_MS = 3000L
    }
}
