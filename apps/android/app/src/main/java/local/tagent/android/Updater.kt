package local.tagent.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.webkit.CookieManager
import local.tagent.android.core.AppUpdate
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
import local.tagent.android.core.UpdateCheck
import local.tagent.android.core.UpdateOffer
import local.tagent.android.core.VersionCompare
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The app's own updates ("Updates" in docs/design/android-app.md). The engine offers the app of its version (GET /api/system/android-app); the
 * app asks it at most every 30 minutes while it is open, downloads a newer app in the background with the login cookie into its own folder,
 * checks the size and the SHA-256, and installs it with the PackageInstaller:
 * - by itself once the app has been in the background for a minute (Android 12 and later allow an app to update itself without asking once it
 *   is allowed to install apps; the update restarts the app);
 * - when Android needs the person (the first update, an older Android, installs not allowed yet), the page shows "Version X is ready" with
 *   Install, and App settings has the same row; the installer asks there.
 * A version Android refused (another signing key, an older version code) is not offered again.
 * "Install updates automatically" in App settings (EngineStore.autoInstallUpdates, on by default) is kept here: off, updates are still checked and
 * downloaded, but only the person's Install starts the installer (`install(byPerson = true)`).
 */
class Updater private constructor(private val context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val dir = File(context.noBackupFilesDir, "updates")
    private val busy = AtomicBoolean(false)
    private val settings = EngineStore(PrefsStore(context))
    private val main = Handler(Looper.getMainLooper())

    /** Whether the page (MainActivity) is in front; set by MainActivity.onStart and onStop. An install without the person waits while it is. */
    @Volatile var pageInFront = false

    /** When an install without the person was last started (elapsed realtime), so the page's timer and an event's do not both start one. */
    @Volatile private var quietInstallAt = 0L
    private val installWhileAway = Runnable { if (!pageInFront) install(byPerson = false) }

    /** The switch "Install updates automatically": whether a downloaded update may be installed without the person (the minute in the background). */
    var autoInstall: Boolean
        get() = settings.autoInstallUpdates
        set(value) { settings.autoInstallUpdates = value }

    /** True when the downloaded update waits for the person: Android asked for the person, or the automatic install is off. */
    val waitsForPerson: Boolean get() = ready != null && AppUpdate.waitsForPerson(needsPerson, autoInstall)

    /** Called on the main thread when an update became ready, needs the person, or failed. */
    var listener: (() -> Unit)? = null

    /** The version that is downloaded, checked and newer than this app, or null. */
    val ready: String?
        get() = prefs.getString(KEY_READY, null)?.takeIf { VersionCompare.isNewer(it, BuildConfig.VERSION_NAME) && file(it).isFile }

    /** True when Android asked for the person at the last install without the person (the page shows Install). */
    val needsPerson: Boolean get() = ready != null && prefs.getString(KEY_NEEDS_PERSON, null) == ready

    /** The last message of a refused install, for App settings. */
    val lastError: String? get() = prefs.getString(KEY_ERROR, null)

    private fun file(version: String) = File(dir, "t-agent-$version.apk")

    /** Removes downloads that are installed already or replaced (at start and after a download). */
    fun tidy() {
        val keep = ready?.let { file(it).name }
        dir.listFiles()?.forEach { if (it.name != keep) it.delete() }
        if (keep == null) prefs.edit().remove(KEY_READY).remove(KEY_NEEDS_PERSON).apply()
    }

    /**
     * Asks the engine at `base` for a newer app and downloads it. Not more often than every 30 minutes unless `force`; `then` runs on the main
     * thread afterwards with the ready version (or null).
     */
    fun check(base: String, force: Boolean = false, then: ((String?) -> Unit)? = null) {
        val now = System.currentTimeMillis()
        val last = prefs.getLong(KEY_LAST_CHECK, -1L).takeIf { it >= 0 }
        if (!force && !AppUpdate.shouldCheck(last, now)) { then?.let { done -> Live.post { done(ready) } }; return }
        if (!busy.compareAndSet(false, true)) { then?.let { done -> Live.post { done(null) } }; return }
        prefs.edit().putLong(KEY_LAST_CHECK, now).apply()
        Live.background {
            var changed = false
            try {
                val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
                val cookie = CookieManager.getInstance().getCookie(base)
                val reply = Live.get(AppUpdate.infoUrl(base), cookie, agent)
                MainEngineFlag.note(context, reply)
                val answer = reply?.takeIf { it.status == 200 }
                val offer = answer?.let { AppUpdate.offer(runCatching { Json.parse(it.body) }.getOrNull(), BuildConfig.VERSION_NAME, prefs.getString(KEY_REFUSED, null)) }
                if (offer != null && ready != offer.version && download(AppUpdate.apkUrl(base), cookie, agent, offer)) {
                    prefs.edit().putString(KEY_READY, offer.version).remove(KEY_NEEDS_PERSON).remove(KEY_ERROR).apply()
                    tidy()
                    changed = true
                }
            } finally {
                busy.set(false)
                Live.post {
                    if (changed) listener?.invoke()
                    then?.invoke(ready)
                }
            }
        }
    }

    /**
     * "Check for updates" of App settings: asks the engine at `base` now (no interval, nothing downloaded) and tells the state with
     * AppUpdate.checkState; `then` runs on the main thread. `engineVersion` is the engine's own version when the caller knows it.
     */
    fun inspect(base: String, engineVersion: String?, then: (UpdateCheck) -> Unit) {
        Live.background {
            val agent = "T-AgentAndroid/" + BuildConfig.VERSION_NAME
            val cookie = CookieManager.getInstance().getCookie(base)
            val answer = Live.get(AppUpdate.infoUrl(base), cookie, agent)
            // An engine that is not the main one refuses the app (409 APP_MAIN_ENGINE_ONLY): "Sign in to the main engine <name>".
            val mainOnly = MainEngineFlag.note(context, answer)
            // An engine that does not know the question (404) answered; anything else but 200 (no network, a login that is gone) did not.
            val reachable = answer != null && (answer.status == 200 || answer.status == 404)
            val info = answer?.takeIf { it.status == 200 }?.let { runCatching { Json.parse(it.body) }.getOrNull() }
            val result = AppUpdate.checkState(BuildConfig.VERSION_NAME, info, ready, reachable, prefs.getString(KEY_REFUSED, null), engineVersion, mainOnly)
            Live.post { then(result) }
        }
    }

    private fun download(url: String, cookie: String?, agent: String, offer: UpdateOffer): Boolean {
        dir.mkdirs()
        val target = file(offer.version)
        val part = File(dir, target.name + ".part")
        var connection: HttpURLConnection? = null
        try {
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = 30000
                useCaches = false
                instanceFollowRedirects = false
                if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                setRequestProperty("User-Agent", agent)
            }
            if (connection.responseCode != 200) return false
            val digest = MessageDigest.getInstance("SHA-256")
            var total = 0L
            connection.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        if (total > offer.size) return false
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                    }
                }
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            if (total != offer.size || hex != offer.sha256) return false
            return part.renameTo(target)
        } catch (e: Exception) {
            return false
        } finally {
            connection?.disconnect()
            part.delete()
        }
    }

    /**
     * Installs the ready update. `byPerson`: the person pressed Install, so Android's confirmation is shown when it needs one; otherwise only
     * an install without the person is tried, and a request for the person is kept for the page's Install. Without the person it does nothing
     * (false) while "Install updates automatically" is off.
     */
    fun install(byPerson: Boolean): Boolean {
        // The one place that keeps an install without the person off when the switch is off (every background trigger comes here).
        if (!AppUpdate.mayInstall(byPerson, autoInstall)) return false
        val version = ready ?: return false
        if (!byPerson) {
            val now = SystemClock.elapsedRealtime()
            if (quietInstallAt != 0L && now - quietInstallAt < AppUpdate.INSTALL_DELAY_MS) return false
            quietInstallAt = now
        }
        val apk = file(version)
        Live.background {
            try {
                val installer = context.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                params.setAppPackageName(context.packageName)
                params.setSize(apk.length())
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                val id = installer.createSession(params)
                installer.openSession(id).use { session ->
                    session.openWrite("t-agent.apk", 0, apk.length()).use { out ->
                        apk.inputStream().use { it.copyTo(out) }
                        session.fsync(out)
                    }
                    val status = Intent(context, UpdateReceiver::class.java)
                        .setAction(ACTION_STATUS)
                        .putExtra(EXTRA_BY_PERSON, byPerson)
                        .putExtra(EXTRA_VERSION, version)
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                    session.commit(PendingIntent.getBroadcast(context, id, status, flags).intentSender)
                }
            } catch (e: Exception) {
                prefs.edit().putString(KEY_ERROR, e.message ?: e.javaClass.simpleName).apply()
                Live.post { listener?.invoke() }
            }
        }
        return true
    }

    /**
     * An update that an event of the engine brought while the page is not in front ("Events" in docs/design/android-app.md): installed by the rule of
     * "Updates", after the app has been in the background for [AppUpdate.INSTALL_DELAY_MS]; MainActivity.onStart cancels it ([pageShown]). Only while
     * "Install updates automatically" is on; otherwise the page's message offers Install, as for any update.
     */
    fun installWhenAway() {
        if (pageInFront || ready == null || !autoInstall) return
        main.removeCallbacks(installWhileAway)
        main.postDelayed(installWhileAway, AppUpdate.INSTALL_DELAY_MS)
    }

    /** The page came to the front (true) or went away (false). */
    fun pageShown(shown: Boolean) {
        pageInFront = shown
        if (shown) main.removeCallbacks(installWhileAway)
    }

    /** The PackageInstaller's answer (UpdateReceiver). */
    internal fun onStatus(intent: Intent) {
        val version = intent.getStringExtra(EXTRA_VERSION) ?: return
        val byPerson = intent.getBooleanExtra(EXTRA_BY_PERSON, false)
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (byPerson && confirm != null) {
                    context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } else {
                    // Not now: the session is dropped, and the page offers Install the next time the app is open.
                    val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
                    if (id >= 0) runCatching { context.packageManager.packageInstaller.abandonSession(id) }
                    prefs.edit().putString(KEY_NEEDS_PERSON, version).apply()
                }
            }
            PackageInstaller.STATUS_SUCCESS -> prefs.edit().remove(KEY_READY).remove(KEY_NEEDS_PERSON).remove(KEY_ERROR).apply()
            PackageInstaller.STATUS_FAILURE_ABORTED -> prefs.edit().putString(KEY_NEEDS_PERSON, version).apply()
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE, PackageInstaller.STATUS_FAILURE_INVALID -> {
                // Refused for good (another signing key, an older version code, a broken file): not offered again.
                prefs.edit().putString(KEY_REFUSED, version).putString(KEY_ERROR, statusMessage(intent)).remove(KEY_READY).remove(KEY_NEEDS_PERSON).apply()
                tidy()
            }
            // Blocked, no space, a failure of the moment: kept, and offered to the person.
            else -> prefs.edit().putString(KEY_ERROR, statusMessage(intent)).putString(KEY_NEEDS_PERSON, version).apply()
        }
        Live.post { listener?.invoke() }
    }

    private fun statusMessage(intent: Intent): String = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: AppLocale.texts(context).getString(R.string.update_refused)

    companion object {
        const val ACTION_STATUS = "local.tagent.android.UPDATE_STATUS"
        private const val EXTRA_BY_PERSON = "by_person"
        private const val EXTRA_VERSION = "version"
        private const val PREFS = "updates"
        private const val KEY_LAST_CHECK = "last_check"
        private const val KEY_READY = "ready"
        private const val KEY_NEEDS_PERSON = "needs_person"
        private const val KEY_REFUSED = "refused"
        private const val KEY_ERROR = "error"

        @Volatile private var instance: Updater? = null

        fun get(context: Context): Updater =
            instance ?: synchronized(this) { instance ?: Updater(context.applicationContext).also { instance = it } }
    }
}

/** Receives the PackageInstaller's answers for Updater (not exported: only the system's PendingIntent of this app reaches it). */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Updater.ACTION_STATUS) Updater.get(context).onStatus(intent)
    }
}
