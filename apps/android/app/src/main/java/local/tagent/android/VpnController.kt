package local.tagent.android

import local.tagent.android.core.MihomoApi

/**
 * The calls to the running core's controller ("The controller" in docs/design/android-vpn.md): 127.0.0.1, the port and the secret of this run. For a background thread.
 * A null answer means the core did not answer.
 */
object VpnController {
    fun call(method: String, path: String, body: String? = null, timeoutMs: Int = 6000, maxBytes: Int = 4 * 1024 * 1024): HttpAnswer? {
        val port = VpnRuntime.port
        if (port == 0) return null
        return HttpCall(
            method, MihomoApi.base(port) + path, null, "T-AgentAndroid/" + BuildConfig.VERSION_NAME, mapOf("Authorization" to "Bearer " + VpnRuntime.secret),
            readTimeoutMs = timeoutMs, maxBytes = maxBytes, jsonBody = body,
        ).execute()
    }

    fun get(path: String, timeoutMs: Int = 6000): HttpAnswer? = call("GET", path, timeoutMs = timeoutMs)
}
