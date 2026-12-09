package local.tagent.android

import android.content.Context
import local.tagent.android.core.VpnApps
import java.io.File

/**
 * What the VPN keeps on this phone ("On the phone" in docs/design/android-vpn.md): the engine's copy of the profile and its ETag, the core's working folder, the log,
 * and the small settings. All of it is in the app's noBackup folder or private preferences (the app allows no backup), and none of it is a secret of the engine's
 * other settings: the profile does hold the proxies' passwords, so the files are private to the app.
 */
class VpnStore(context: Context) {
    private val app = context.applicationContext
    private val prefs = PrefsStore(app, "tagent_vpn")

    val dir: File = File(app.noBackupFilesDir, "vpn").also { it.mkdirs() }
    val home: File = File(dir, "home").also { it.mkdirs() }
    val config: File = File(dir, "config.yaml")
    val log: File = File(dir, "core.log")
    private val profileFile = File(dir, "profile.yaml")
    private val pidFile = File(dir, "core.pid")

    /** The profile of the engine's subscription, as it was fetched; null when none was fetched yet. */
    val profile: String? get() = if (profileFile.isFile) profileFile.readText() else null
    /** Whether a profile was fetched, without reading it (the line of App settings asks on every return). */
    val hasProfile: Boolean get() = profileFile.isFile

    val etag: String? get() = if (profileFile.isFile) prefs.getString(ETAG) else null

    fun saveProfile(text: String, etag: String?) {
        val temp = File(dir, "profile.yaml.tmp")
        temp.writeText(text)
        temp.setReadable(false, false)
        temp.setReadable(true, true)
        temp.renameTo(profileFile)
        if (etag == null) prefs.remove(ETAG) else prefs.putString(ETAG, etag)
        fetchedMs = System.currentTimeMillis()
    }

    var fetchedMs: Long?
        get() = prefs.getString(FETCHED)?.toLongOrNull()
        set(value) = if (value == null) prefs.remove(FETCHED) else prefs.putString(FETCHED, value.toString())

    /**
     * rule, global or direct. Kept on this phone only, like the proxy chosen in each group (the core's own cache in [home]): both are the state of the core running
     * on this phone, set on its VPN screen and sent to that core at once; the shared choices (the subscription and the apps) are on the engine.
     */
    var mode: String
        get() = prefs.getString(MODE)?.takeIf { it in listOf("rule", "global", "direct") } ?: "rule"
        set(value) = prefs.putString(MODE, value)

    /** The apps the VPN carries: the engine's choice (shared by every device), kept here so that the VPN works without the engine. */
    var apps: VpnApps.Selection
        get() = VpnApps.parse(prefs.getString(APPS)) ?: VpnApps.Selection.DEFAULT
        set(value) = prefs.putString(APPS, VpnApps.toJson(value))

    /** A change of the apps that the engine has not taken yet (sent again the next time). */
    var appsDirty: Boolean
        get() = prefs.getBoolean(APPS_DIRTY, false)
        set(value) = prefs.putBoolean(APPS_DIRTY, value)

    /** The engine's address the VPN screen last used, for the profile and the apps. */
    var base: String?
        get() = prefs.getString(BASE)
        set(value) = if (value.isNullOrEmpty()) prefs.remove(BASE) else prefs.putString(BASE, value)

    /**
     * The app version (version code) on which this phone did not let the core's own connections out while T-Agent itself was inside the tunnel, so T-Agent is
     * kept outside ("T-Agent outside on this phone" in docs/design/android-vpn.md); null when it is not. Per phone on purpose, not shared like the apps: it
     * records how this phone's Android treats the core's sockets, which another phone does not share. Cleared by "Try again" on the VPN screen; a new
     * version of the app tries again by itself (the saved version no longer matches).
     */
    var selfOutsideVersion: Long?
        get() = prefs.getString(SELF_OUTSIDE)?.toLongOrNull()
        set(value) = if (value == null) prefs.remove(SELF_OUTSIDE) else prefs.putString(SELF_OUTSIDE, value.toString())

    /**
     * "Detailed log" on the VPN screen ("The core's settings for power" in docs/design/android-vpn.md): the core logs at the profile's own level (a line per
     * connection) instead of warning. Per phone: it is about this phone's core and its log, turned on for a while to look into a problem here.
     */
    var detailedLog: Boolean
        get() = prefs.getBoolean(DETAILED_LOG, false)
        set(value) = prefs.putBoolean(DETAILED_LOG, value)

    var corePid: Int
        get() = pidFile.takeIf { it.isFile }?.readText()?.trim()?.toIntOrNull() ?: 0
        set(value) { if (value > 0) pidFile.writeText(value.toString()) else pidFile.delete() }

    private companion object {
        const val ETAG = "profile_etag"
        const val FETCHED = "profile_fetched_ms"
        const val MODE = "mode"
        const val APPS = "apps"
        const val APPS_DIRTY = "apps_dirty"
        const val BASE = "base"
        const val SELF_OUTSIDE = "self_outside_version"
        const val DETAILED_LOG = "detailed_log"
    }
}
