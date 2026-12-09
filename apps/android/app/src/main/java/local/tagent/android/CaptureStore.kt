package local.tagent.android

import android.content.Context
import local.tagent.android.core.Capture
import local.tagent.android.core.Json
import local.tagent.android.core.JsonException

/**
 * The capture settings on this phone ("HTTP/HTTPS capture" in docs/design/android-vpn.md): the rules and the apps the person saved, never synced or sent to the
 * engine (capture is a debugging tool of this phone, and its rules name the apps and hosts being debugged here). Whether capture is on is not kept: it starts
 * off with every start of the app ([VpnRuntime.captureOn]).
 */
class CaptureStore(context: Context) {
    private val prefs = PrefsStore(context.applicationContext, "tagent_vpn")

    var settings: Capture.Settings
        get() {
            val map = try { prefs.getString(KEY)?.let { Json.parse(it) as? Map<*, *> } } catch (e: JsonException) { null } ?: return Capture.Settings()
            fun list(name: String) = (map[name] as? List<*>)?.filterIsInstance<String>() ?: emptyList()
            return Capture.Settings(
                enabled = false, https = map["https"] == true, tls12Only = map["tls12Only"] == true,
                domains = list("domains"), paths = list("paths"), packages = list("packages"),
            )
        }
        set(value) = prefs.putString(
            KEY,
            Json.write(mapOf("https" to value.https, "tls12Only" to value.tls12Only, "domains" to value.domains, "paths" to value.paths, "packages" to value.packages)),
        )

    private companion object {
        const val KEY = "capture_settings"
    }
}
