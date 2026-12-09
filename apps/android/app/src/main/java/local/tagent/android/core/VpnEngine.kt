package local.tagent.android.core

/**
 * What the app asks of its engine for the VPN ("The app's route" in docs/design/android-vpn.md): the profile (`GET /api/android-app/vpn-profile`, with the web view's
 * login cookie and an ETag) and the choice of apps (`GET` and `PUT /api/android-app/vpn-apps`). Only the decisions are here; the calls are in VpnSync.kt.
 */
object VpnEngine {
    const val PROFILE_MAX_BYTES = 6 * 1024 * 1024
    private const val PROFILE_REFRESH_MS = 6L * 60 * 60 * 1000

    /** `refresh` asks the engine to fetch the subscription again first (the Update button; the engine does it at most every 30 seconds). */
    fun profileUrl(base: String, refresh: Boolean = false): String = base.trimEnd('/') + "/api/android-app/vpn-profile" + if (refresh) "?refresh=1" else ""

    fun appsUrl(base: String): String = base.trimEnd('/') + "/api/android-app/vpn-apps"

    /** Why the engine gave no profile. MAIN_ENGINE_ONLY: the engine is not the main one and refuses the app ([MainEngineOnly]). */
    enum class Failure { NO_SUBSCRIPTION, UNAVAILABLE, SIGN_IN, UNREACHABLE, OTHER, MAIN_ENGINE_ONLY }

    sealed class ProfileResult {
        /** A new copy: `etag` is the header as the engine sent it (with its quotes). */
        class Updated(val text: String, val etag: String?) : ProfileResult()
        object NotModified : ProfileResult()
        /** `main`: the main engine's name for [Failure.MAIN_ENGINE_ONLY]. */
        class Failed(val reason: Failure, val main: String? = null) : ProfileResult()
    }

    /** The meaning of an answer of the profile route; `status` 0 means no answer at all. */
    fun profileResult(status: Int, etag: String?, body: String): ProfileResult = when {
        status == 0 -> ProfileResult.Failed(Failure.UNREACHABLE)
        status == 304 -> ProfileResult.NotModified
        MainEngineOnly.nameOf(status, body) != null -> ProfileResult.Failed(Failure.MAIN_ENGINE_ONLY, MainEngineOnly.nameOf(status, body))
        status == 200 -> if (body.isBlank()) ProfileResult.Failed(Failure.OTHER) else ProfileResult.Updated(body, etag?.takeIf { it.isNotBlank() && it.length <= 200 })
        status == 401 || status == 403 -> ProfileResult.Failed(Failure.SIGN_IN)
        status == 404 -> ProfileResult.Failed(if (errorCode(body) == "VPN_NO_SUBSCRIPTION") Failure.NO_SUBSCRIPTION else Failure.SIGN_IN) // the login gate answers 404 without a login
        status == 502 -> ProfileResult.Failed(Failure.UNAVAILABLE)
        else -> ProfileResult.Failed(Failure.OTHER)
    }

    private fun errorCode(body: String): String? = try { (Json.parse(body) as? Map<*, *>)?.get("error") as? String } catch (e: JsonException) { null }

    /** Whether to ask the engine for the profile when the VPN starts: never fetched, the clock went back, or the copy is older than six hours. */
    fun shouldRefresh(lastMs: Long?, nowMs: Long): Boolean = lastMs == null || nowMs < lastMs || nowMs - lastMs >= PROFILE_REFRESH_MS

    /** The sentence of a failure, for the status line of the VPN screen. */
    fun failureText(reason: Failure, hasCopy: Boolean, main: String? = null): String {
        val tail = if (hasCopy) " The saved profile is used." else ""
        return when (reason) {
            Failure.NO_SUBSCRIPTION -> "No subscription is set. Add one in T-Agent: Settings > Apps > Android app > VPN."
            Failure.UNAVAILABLE -> "The engine could not fetch the subscription.$tail"
            Failure.SIGN_IN -> "Sign in again in T-Agent to update the profile.$tail"
            Failure.UNREACHABLE -> "The engine is not reachable.$tail"
            Failure.OTHER -> "The engine did not give a profile.$tail"
            Failure.MAIN_ENGINE_ONLY -> MainEngineOnly.text(main ?: "the main engine") + " to update the profile.$tail"
        }
    }
}
