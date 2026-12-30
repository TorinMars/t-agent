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
import local.tagent.android.core.ApkDownload
import local.tagent.android.core.ApkSource
import local.tagent.android.core.AppUpdate
import local.tagent.android.core.DeltaRefused
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Json
import local.tagent.android.core.UpdateCheck
import local.tagent.android.core.UpdateOffer
import local.tagent.android.core.VersionCompare
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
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
 * The download fetches only what changed when it can: the large entries of the installed app that the new one has unchanged (the VPN core) are copied
 * from it, the rest comes by Range, and the result must have the offer's size and SHA-256; anything else falls back to the whole file (ApkDownload,
 * "Delta updates" in docs/design/android-app-delta.md). A download that breaks off is continued by the next check.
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

    /** Called on the main thread while a download runs: the bytes fetched of those to fetch, and the whole app's size (App settings' check row). */
    var progress: ((fetched: Long, total: Long, size: Long) -> Unit)? = null

    /** The version that is downloaded, checked and newer than this app, or null. */
    val ready: String?
        get() = prefs.getString(KEY_READY, null)?.takeIf { VersionCompare.isNewer(it, BuildConfig.VERSION_NAME) && file(it).isFile }

    /** True when Android asked for the person at the last install without the person (the page shows Install). */
    val needsPerson: Boolean get() = ready != null && prefs.getString(KEY_NEEDS_PERSON, null) == ready

    /** The last message of a refused install, for App settings. */
    val lastError: String? get() = prefs.getString(KEY_ERROR, null)

    /** What the download of the ready update fetched over the network, and the app's size (equal for a whole download), or null. */
    val readyFetched: Pair<Long, Long>?
        get() = ready?.takeIf { prefs.getString(KEY_FETCHED_VERSION, null) == it }?.let { prefs.getLong(KEY_FETCHED, -1) to prefs.getLong(KEY_FETCHED_SIZE, -1) }
            ?.takeIf { it.first >= 0 && it.second > 0 }

    private fun file(version: String) = File(dir, "t-agent-$version.apk")

    /**
     * Removes downloads that are installed already or replaced (at start and after a download). A part of a version newer than the app stays, so a
     * download that broke off continues at the next check; the download of another version removes it.
     */
    fun tidy() {
        val keep = ready?.let { file(it).name }
        dir.listFiles()?.forEach { found ->
            val partOf = PART_NAME.matchEntire(found.name)?.groupValues?.get(1)
            if (found.name != keep && (partOf == null || !VersionCompare.isNewer(partOf, BuildConfig.VERSION_NAME))) found.delete()
        }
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
        val record = File(dir, target.name + ".part.info")
        // A part of another version is of no use.
        dir.listFiles()?.forEach { if (PART_NAME.matches(it.name) && it != part && it != record) it.delete() }
        // The installed app (read only): its unchanged large entries need not be fetched again.
        val installed = runCatching { File(context.applicationInfo.sourceDir) }.getOrNull()?.takeIf { it.isFile && it.canRead() }
        var lastPost = 0L
        val onProgress = ApkDownload.Progress { fetched, total, size ->
            val now = SystemClock.elapsedRealtime()
            if (fetched == 0L || fetched >= total || now - lastPost >= 250) {
                lastPost = now
                Live.post { progress?.invoke(fetched, total, size) }
            }
        }
        val result = try {
            ApkDownload(part, record).run(offer, installed, EngineApk(url, cookie, agent, offer.size), onProgress)
        } catch (e: Exception) {
            // A break (no network, the engine went away): the part stays for the next check.
            return false
        } ?: return false
        record.delete()
        if (!part.renameTo(target)) return false
        prefs.edit().putString(KEY_FETCHED_VERSION, offer.version).putLong(KEY_FETCHED, result.fetched).putLong(KEY_FETCHED_SIZE, result.size).apply()
        return true
    }

    /**
     * The engine's file (GET /api/system/android-app/apk, with the login cookie, no redirects) for [ApkDownload]: exact ranges for the delta, the file
     * from an offset for the whole download. The engine's file answers Range and If-Range (Express's sendFile); the first validator it gives is sent
     * with every later range, so a file that changed underneath answers 200 and the delta stops.
     */
    private class EngineApk(private val url: String, private val cookie: String?, private val agent: String, private val size: Long) : ApkSource {
        private var validator: String? = null

        private fun open(range: String?): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8000
            readTimeout = 30000
            useCaches = false
            instanceFollowRedirects = false
            if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
            setRequestProperty("User-Agent", agent)
            // The bytes as stored: no transparent gzip, so the ranges are of the file itself.
            setRequestProperty("Accept-Encoding", "identity")
            if (range != null) {
                setRequestProperty("Range", range)
                validator?.let { setRequestProperty("If-Range", it) }
            }
        }

        private fun body(connection: HttpURLConnection): InputStream = object : FilterInputStream(connection.inputStream) {
            override fun close() {
                try { super.close() } finally { connection.disconnect() }
            }
        }

        private fun noteValidator(connection: HttpURLConnection) {
            if (validator == null) validator = connection.getHeaderField("ETag")?.takeIf { !it.startsWith("W/") } ?: connection.getHeaderField("Last-Modified")
        }

        override fun range(start: Long, end: Long): InputStream {
            val connection = open("bytes=$start-${end - 1}")
            val status = try { connection.responseCode } catch (e: IOException) { connection.disconnect(); throw e }
            if (status != 206 || connection.getHeaderField("Content-Range") != "bytes $start-${end - 1}/$size") {
                connection.disconnect()
                // An engine that ignores Range (200), a file that changed (200 under If-Range), another range: the delta stops.
                if (status == 200 || status == 206 || status == 416) throw DeltaRefused("range answer $status")
                throw IOException("the engine answered $status")
            }
            noteValidator(connection)
            return body(connection)
        }

        override fun from(start: Long): Pair<Long, InputStream> {
            val connection = open(if (start > 0) "bytes=$start-" else null)
            val status = try { connection.responseCode } catch (e: IOException) { connection.disconnect(); throw e }
            val contentRange = connection.getHeaderField("Content-Range")
            when {
                status == 206 && contentRange == "bytes $start-${size - 1}/$size" -> Unit
                status == 200 && (connection.contentLengthLong < 0 || connection.contentLengthLong == size) -> {}
                else -> {
                    connection.disconnect()
                    throw IOException("the engine answered $status")
                }
            }
            noteValidator(connection)
            return (if (status == 206) start else 0L) to body(connection)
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
                    // The install ends the process without a callback: T-Music's place is written first.
                    MusicService.saveBeforeInstall()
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
                    MusicService.playback?.save()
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
        private const val KEY_FETCHED_VERSION = "fetched_version"
        private const val KEY_FETCHED = "fetched"
        private const val KEY_FETCHED_SIZE = "fetched_size"

        /** A part of a download and its record: t-agent-<version>.apk.part and .part.info. */
        private val PART_NAME = Regex("^t-agent-(\\d{1,4}\\.\\d{1,4}\\.\\d{1,4})\\.apk\\.part(?:\\.info)?$")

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
