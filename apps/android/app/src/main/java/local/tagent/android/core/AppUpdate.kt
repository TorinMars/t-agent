package local.tagent.android.core

/** A newer app the engine offers: its version, its size in bytes and its SHA-256 (lower-case hex). */
data class UpdateOffer(val version: String, val size: Long, val sha256: String)

/** What App settings tells after "Check for updates" ("Updates" in docs/design/android-app.md). */
enum class UpdateCheckState {
    /** The app is as new as the engine's (`version` is the app's). */
    UP_TO_DATE,

    /** The engine offers a newer app (`version`); the row becomes "Update to X", which downloads it. */
    AVAILABLE,

    /** A newer app (`version`) is downloaded; the row becomes "Install now". */
    DOWNLOADED,

    /** The engine is older than this app (`version` is the engine's, or the app it offers): update the engine first. */
    ENGINE_OLDER,

    /** The engine is getting its app from GitHub (`version`: the engine's version, when known). */
    FETCHING,

    /** The engine could not get its app (`fetch`: the reason, from the engine's error code). */
    FETCH_ERROR,

    /** The engine did not answer. */
    UNREACHABLE,

    /** The engine has no app to offer (none built or fetched, or an engine that does not know the question). */
    NO_APP,

    /** The engine offers a newer app (`version`) that this app will not take: Android refused it before, or its description is not valid. */
    NOT_INSTALLABLE,

    /**
     * The engine is not the main one and refuses the app (409 APP_MAIN_ENGINE_ONLY, [MainEngineOnly]); `version` is the main engine's name. The app
     * gets updates again once it is signed in to the main engine.
     */
    MAIN_ENGINE_ONLY,
}

/** Why the engine could not get its app from GitHub; the Android side maps each to its string (`fetch_error_*`). */
enum class FetchFailure { UNKNOWN, NOT_RELEASED, HTTP, HASH, SIZE, META, UNTRUSTED, TIMEOUT, WRITE, REPOSITORY, FAILED, OTHER }

/** A failed fetch: its kind, and [detail]: GitHub's HTTP status for [FetchFailure.HTTP], the engine's code as it is for [FetchFailure.OTHER], else empty. */
data class FetchReason(val failure: FetchFailure, val detail: String = "")

/** The answer of [AppUpdate.checkState]: the state, the version it speaks of, the reason of a failed fetch and the engine's release page (null unless valid). */
data class UpdateCheck(val state: UpdateCheckState, val version: String? = null, val fetch: FetchReason? = null, val releaseUrl: String? = null)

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

    /**
     * What "Check for updates" tells. `info` is the engine's answer to GET /api/system/android-app (null when it gave none that can be read),
     * `ready` the version downloaded here (newer than the app, or null), `reachable` whether the engine answered at all, `refused` the version
     * Android refused before, `engineVersion` the engine's own version when known (from its version answer). The order:
     * 1. a newer app on offer: DOWNLOADED when it is the one downloaded, else AVAILABLE;
     * 2. a downloaded app (the engine offers nothing newer, or does not answer): DOWNLOADED, because installing needs no engine;
     * 3. the engine did not answer: UNREACHABLE; an answer that is not a description: NO_APP;
     * 3b. the engine is not the main one and refused the app (`mainEngineOnly`, the main engine's name): MAIN_ENGINE_ONLY;
     * 4. the engine's own version, when known: older than the app: ENGINE_OLDER; the same: UP_TO_DATE;
     * 5. the engine is fetching its app: FETCHING; its fetch failed: FETCH_ERROR;
     * 6. the app on offer: newer but not usable: NOT_INSTALLABLE; the same: UP_TO_DATE; older: ENGINE_OLDER; none: NO_APP.
     */
    fun checkState(current: String, info: Any?, ready: String?, reachable: Boolean, refused: String?, engineVersion: String? = null, mainEngineOnly: String? = null): UpdateCheck {
        val map = info as? Map<*, *>
        val releaseUrl = releaseUrl(map)
        val offer = if (reachable) offer(map, current, refused) else null
        if (offer != null) {
            return UpdateCheck(if (ready == offer.version) UpdateCheckState.DOWNLOADED else UpdateCheckState.AVAILABLE, offer.version, releaseUrl = releaseUrl)
        }
        if (ready != null && VersionCompare.isNewer(ready, current)) return UpdateCheck(UpdateCheckState.DOWNLOADED, ready, releaseUrl = releaseUrl)
        if (mainEngineOnly != null) return UpdateCheck(UpdateCheckState.MAIN_ENGINE_ONLY, mainEngineOnly)
        if (!reachable) return UpdateCheck(UpdateCheckState.UNREACHABLE)
        if (map == null) return UpdateCheck(UpdateCheckState.NO_APP)
        val engine = engineVersion?.takeIf { VersionCompare.parts(it) != null }
        if (engine != null) {
            val order = VersionCompare.compare(engine, current) ?: 0
            if (order < 0) return UpdateCheck(UpdateCheckState.ENGINE_OLDER, engine, releaseUrl = releaseUrl)
            if (order == 0) return UpdateCheck(UpdateCheckState.UP_TO_DATE, current, releaseUrl = releaseUrl)
        }
        if (map["fetching"] == true) return UpdateCheck(UpdateCheckState.FETCHING, engine, releaseUrl = releaseUrl)
        val code = map["fetch_error"] as? String
        if (code != null) return UpdateCheck(UpdateCheckState.FETCH_ERROR, engine, fetchErrorReason(code), releaseUrl)
        if (map["available"] == true) {
            val version = map["version"] as? String
            val order = VersionCompare.compare(version, current)
            return when {
                order == null -> UpdateCheck(UpdateCheckState.NO_APP, releaseUrl = releaseUrl)
                order > 0 -> UpdateCheck(UpdateCheckState.NOT_INSTALLABLE, version, releaseUrl = releaseUrl)
                order == 0 -> UpdateCheck(UpdateCheckState.UP_TO_DATE, current, releaseUrl = releaseUrl)
                else -> UpdateCheck(UpdateCheckState.ENGINE_OLDER, version, releaseUrl = releaseUrl)
            }
        }
        return UpdateCheck(UpdateCheckState.NO_APP, releaseUrl = releaseUrl)
    }

    private val CODE = Regex("^[A-Z0-9_]{1,64}$")
    private val HTTP_CODE = Regex("^ANDROID_APP_FETCH_HTTP_(\\d{3})$")

    /** The reason of the engine's error code of a failed fetch from GitHub (the code itself when it is not known, [FetchFailure.UNKNOWN] for anything odd). */
    fun fetchErrorReason(code: String): FetchReason {
        if (!CODE.matches(code)) return FetchReason(FetchFailure.UNKNOWN)
        HTTP_CODE.matchEntire(code)?.let { return FetchReason(FetchFailure.HTTP, it.groupValues[1]) }
        return when (code) {
            "ANDROID_APP_NOT_RELEASED" -> FetchReason(FetchFailure.NOT_RELEASED)
            "ANDROID_APP_FETCH_HASH" -> FetchReason(FetchFailure.HASH)
            "ANDROID_APP_FETCH_SIZE" -> FetchReason(FetchFailure.SIZE)
            "ANDROID_APP_FETCH_META" -> FetchReason(FetchFailure.META)
            "ANDROID_APP_FETCH_HOST", "ANDROID_APP_FETCH_REDIRECT" -> FetchReason(FetchFailure.UNTRUSTED)
            "ANDROID_APP_FETCH_TIMEOUT" -> FetchReason(FetchFailure.TIMEOUT)
            "ANDROID_APP_FETCH_WRITE" -> FetchReason(FetchFailure.WRITE)
            "ANDROID_APP_FETCH_REPOSITORY" -> FetchReason(FetchFailure.REPOSITORY)
            "ANDROID_APP_FETCH_FAILED" -> FetchReason(FetchFailure.FAILED)
            else -> FetchReason(FetchFailure.OTHER, code)
        }
    }

    private val RELEASE_URL = Regex("^https://github\\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/releases/tag/v\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$")

    /**
     * The engine's `release_url` (the GitHub Release page of its version) when it is exactly that: https, github.com, `<owner>/<repo>/releases/tag/vX.Y.Z`,
     * no "." or ".." part. Anything else is null, so the "Open the release page" row never opens a place the engine made up.
     */
    fun releaseUrl(info: Any?): String? {
        val url = (info as? Map<*, *>)?.get("release_url") as? String ?: return null
        if (url.length > 200) return null
        val match = RELEASE_URL.matchEntire(url) ?: return null
        if (match.groupValues.drop(1).any { part -> part.all { it == '.' } }) return null
        return url
    }

    /** Whether an install may start: always for the person's tap; without the person (the minute in the background) only when "Install updates automatically" is on. */
    fun mayInstall(byPerson: Boolean, autoInstall: Boolean): Boolean = byPerson || autoInstall

    /** Whether the downloaded update waits for the person (the page offers Install): Android asked for the person, or the automatic install is off. */
    fun waitsForPerson(needsPerson: Boolean, autoInstall: Boolean): Boolean = needsPerson || !autoInstall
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
