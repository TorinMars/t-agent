package local.tagent.android

import android.content.Context
import local.tagent.android.core.Subscriptions
import local.tagent.android.core.VpnApps
import local.tagent.android.core.VpnRestore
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
        refusedMs = null
    }

    /**
     * When the engine last gave a profile this phone could not read; null once a profile is kept or the engine answers that the kept one is current. The VPN
     * screen says so while it is set. Per phone: it is about what this phone's app can read.
     */
    var refusedMs: Long?
        get() = prefs.getString(REFUSED)?.toLongOrNull()
        set(value) = if (value == null) prefs.remove(REFUSED) else prefs.putString(REFUSED, value.toString())

    /** Which subscription the saved profile is of (the engine says with the profile), and which one the core's folder and choices were last made for. */
    var profileSubscription: String
        get() = prefs.getString(PROFILE_SUBSCRIPTION) ?: Subscriptions.DEFAULT_ID
        set(value) = prefs.putString(PROFILE_SUBSCRIPTION, value)
    var coreSubscription: String
        get() = prefs.getString(CORE_SUBSCRIPTION) ?: Subscriptions.DEFAULT_ID
        set(value) = prefs.putString(CORE_SUBSCRIPTION, value)

    /**
     * The proxy the person had in each select group, per subscription, so that a subscription gets its own choices back ([Subscriptions.picksAfterSwitch]). Per
     * phone, like the choices in the core's cache: they are the state of the core running here.
     */
    var subscriptionPicks: Map<String, Map<String, String>>
        get() = Subscriptions.decodePicks(prefs.getString(SUBSCRIPTION_PICKS))
        set(value) = prefs.putString(SUBSCRIPTION_PICKS, Subscriptions.encodePicks(value))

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

    /**
     * The picks of select groups the app switched because their node was dead ("Node tests" in docs/design/vpn-engine-core.md): per profile content (a text
     * that carries the profile's key), so a changed profile starts clean. Per phone: it describes this phone's core and what its person had chosen there.
     */
    var selectPicks: Map<String, local.tagent.android.core.SelectFailover.Pick>
        get() = local.tagent.android.core.SelectFailover.decodePicks(prefs.getString(SELECT_PICKS), local.tagent.android.core.SelectFailover.profileKey(profile))
        set(value) = if (value.isEmpty()) prefs.remove(SELECT_PICKS) else prefs.putString(SELECT_PICKS, local.tagent.android.core.SelectFailover.encodePicks(local.tagent.android.core.SelectFailover.profileKey(profile), value))

    /**
     * "Let the engine choose nodes" on the VPN screen: on (the default) = the url-test and fallback groups are select groups the main engine chooses for, off = the
     * profile's own groups and the phone's own tests. Per phone, like the mode Rule/Global/Direct: it describes how this phone runs its core, not what the person
     * does, so it is not synced. A run still starts in self mode when the engine gives no fresh answer ([EngineNodes.useEngine]).
     */
    var engineChooses: Boolean
        get() = prefs.getBoolean(ENGINE_CHOOSES, true)
        set(value) = prefs.putBoolean(ENGINE_CHOOSES, value)

    var corePid: Int
        get() = pidFile.takeIf { it.isFile }?.readText()?.trim()?.toIntOrNull() ?: 0
        set(value) { if (value > 0) pidFile.writeText(value.toString()) else pidFile.delete() }

    /**
     * Whether the person wants the VPN on (docs/design/android-vpn-coming-back.md): set when they turn it on, cleared when they turn it off or Android
     * revokes it, kept through a stop with an error ([VpnRestore.next]). A restart of the phone, an update of the app and Android's restart of the service
     * bring the VPN back while it is set. Per phone on purpose, not shared: it describes this phone's VPN, which no other device runs. Before this was
     * recorded, a core still marked as running in [corePid] counts as on ([VpnRestore.wanted]).
     */
    var wantedOn: Boolean
        get() = VpnRestore.wanted(prefs.getString(WANTED)?.let { it == "on" }, corePid)
        set(value) = prefs.putString(WANTED, if (value) "on" else "off")

    /** Android's recent restarts of the service (wall clock), for [VpnRestore.allowRestart]. Per phone: the life of this phone's process. */
    var restartTimes: List<Long>
        get() = VpnRestore.decodeTimes(prefs.getString(RESTARTS))
        set(value) = if (value.isEmpty()) prefs.remove(RESTARTS) else prefs.putString(RESTARTS, VpnRestore.encodeTimes(value))

    private companion object {
        const val ETAG = "profile_etag"
        const val PROFILE_SUBSCRIPTION = "profile_subscription"
        const val CORE_SUBSCRIPTION = "core_subscription"
        const val SUBSCRIPTION_PICKS = "subscription_picks"
        const val FETCHED = "profile_fetched_ms"
        const val REFUSED = "profile_refused_ms"
        const val MODE = "mode"
        const val APPS = "apps"
        const val APPS_DIRTY = "apps_dirty"
        const val BASE = "base"
        const val SELF_OUTSIDE = "self_outside_version"
        const val DETAILED_LOG = "detailed_log"
        const val SELECT_PICKS = "select_picks"
        const val ENGINE_CHOOSES = "engine_chooses"
        const val WANTED = "wanted_on"
        const val RESTARTS = "restart_times"
    }
}
