package local.tagent.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import local.tagent.android.core.EngineFiles
import local.tagent.android.core.Json
import local.tagent.android.core.MihomoApi
import local.tagent.android.core.PowerCounts
import org.snakeyaml.engine.v2.api.Load
import org.snakeyaml.engine.v2.api.LoadSettings
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

/**
 * The phone's mirror of the main engine's provider files and geo databases ("Files" in docs/design/vpn-engine-core.md); the decisions are in
 * core/EngineFiles.kt.
 * - [sync] (a background thread): reads `GET /api/android-app/vpn-files`, keeps the list in the VPN's folder, and downloads each file the phone lacks or
 *   has in another version (`GET /api/android-app/vpn-file?name=`, resumed with Range and If-Range, the SHA-256 checked before the file replaces the
 *   old one by a rename). Small files on any network, large ones on an unmetered network (or at once when missing and needed). A changed provider
 *   that the running core reads from its mirror is reloaded (`PUT /providers/{proxies|rules}/<name>`); a newly mirrored one is used from the next start.
 * - [startOptions] (the VPN's start): the mirrors that match the kept list, for VpnConfig.
 * Runs at a VPN start, on the event `vpn-files`, and at a wake-up the phone has anyway while files wait for Wi-Fi. An engine without the routes (404):
 * nothing is mirrored and the phone downloads everything itself, as before.
 */
object EngineFilesRunner {
    private const val LIST = "engine-files.json"
    private const val RETRY_WAITING_MS = 30L * 60 * 1000
    @Volatile private var running = false
    @Volatile private var lastSyncMs = 0L
    private val shaCache = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String>>()

    private fun userAgent() = "T-AgentAndroid/" + BuildConfig.VERSION_NAME

    private fun sha256(file: File): String? {
        if (!file.isFile) return null
        val stamp = "${file.length()}:${file.lastModified()}"
        shaCache[file.path]?.takeIf { it.first == stamp }?.let { return it.second }
        return try {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) { val n = input.read(buffer); if (n < 0) break; digest.update(buffer, 0, n) }
            }
            digest.digest().joinToString("") { "%02x".format(it) }.also { shaCache[file.path] = stamp to it }
        } catch (e: Exception) { null }
    }

    private fun sha256(text: String): String = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    private fun saved(store: VpnStore): List<EngineFiles.Entry> = EngineFiles.parseList(File(store.dir, LIST).takeIf { it.isFile }?.readText()) ?: emptyList()

    class StartFiles(val providers: Map<String, Pair<String, String?>>, val geo: Boolean)

    /** The mirrors of the kept list that the phone has in the listed version: the providers by `"<kind>/<key>"`, and whether every listed geo file is there. */
    fun startOptions(store: VpnStore): StartFiles {
        val entries = saved(store)
        val providers = HashMap<String, Pair<String, String?>>()
        var geo = 0
        var geoHave = 0
        for (entry in entries) {
            val have = sha256(File(store.home, entry.localName)) == entry.sha256
            if (entry.kind == "geo") { geo++; if (have) geoHave++ } else if (have) providers["${entry.kind}/${entry.key}"] = entry.localName to entry.source
        }
        return StartFiles(providers, geo > 0 && geoHave == geo)
    }

    /** An unmetered network that is not a VPN, and the type of the network the downloads use (for Battery). */
    private fun network(context: Context): Pair<Boolean, String> {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false to "other"
        var unmetered = false
        var type = "other"
        @Suppress("DEPRECATION")
        for (network in cm.allNetworks) {
            val caps = cm.getNetworkCapabilities(network) ?: continue
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue
            if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) unmetered = true
            type = when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> if (type == "cellular") type else "wifi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                else -> type
            }
        }
        return unmetered to type
    }

    /** Starts a [sync] on a background thread unless one runs. */
    fun syncSoon(context: Context) {
        if (running) return
        running = true
        val app = context.applicationContext
        Live.background { try { sync(app) } catch (e: RuntimeException) { /* the next trigger tries again */ } finally { running = false } }
    }

    /** A wake-up the phone has anyway: files that wait for Wi-Fi are fetched once an unmetered network is up (at most every 30 minutes). */
    fun wake(context: Context) {
        if (VpnRuntime.engineFilesWaiting == 0 || System.currentTimeMillis() - lastSyncMs < RETRY_WAITING_MS) return
        if (!network(context).first) return
        syncSoon(context)
    }

    @Suppress("UNCHECKED_CAST")
    private fun sync(context: Context) {
        lastSyncMs = System.currentTimeMillis()
        val store = VpnStore(context)
        val base = EngineNodesRunner.engineBase(context) ?: return
        val cookie = EngineNodesRunner.cookieOf(base)
        val answer = HttpCall("GET", base.trimEnd('/') + "/api/android-app/vpn-files", cookie, userAgent(), readTimeoutMs = 15_000, maxBytes = 256 * 1024).execute()
        MainEngineFlag.note(context, answer)
        if (answer == null || answer.status != 200) return // an older engine (404), not the main engine, or no answer: nothing changes
        val entries = EngineFiles.parseList(answer.body) ?: return
        val listFile = File(store.dir, LIST)
        File(store.dir, "$LIST.tmp").apply { writeText(answer.body) }.renameTo(listFile)

        val profileText = store.profile ?: ""
        val root = (try { Load(LoadSettings.builder().setMaxAliasesForCollections(100).build()).loadFromString(profileText) } catch (e: Exception) { null }) as? Map<Any?, Any?> ?: emptyMap()
        val (unmetered, type) = network(context)
        var mirrored = 0
        var waiting = 0
        val changed = ArrayList<EngineFiles.Entry>()
        for (entry in entries) {
            val local = File(store.home, entry.localName)
            val decision = EngineFiles.decide(entry, sha256(local), unmetered, EngineFiles.needed(entry, root, profileText))
            when (decision) {
                EngineFiles.Decision.HAVE -> mirrored++
                EngineFiles.Decision.WAIT_UNMETERED -> waiting++
                EngineFiles.Decision.SKIP -> {}
                EngineFiles.Decision.FETCH -> if (download(base, cookie, entry, local, type)) { mirrored++; changed += entry }
            }
        }
        // Mirrored provider files the engine no longer lists are removed (the geo databases stay: the core reads them anyway).
        // A part of a listed file stays, so its download resumes at the next sync.
        val keep = entries.filter { it.kind != "geo" }.flatMap { File(store.home, it.localName).path.let { path -> listOf(path, "$path.part", "$path.part.sha") } }.toSet()
        File(store.home, EngineFiles.DIR).walkBottomUp().forEach { file -> if (file.isFile && file.path !in keep) file.delete() }
        VpnRuntime.engineFilesMirrored = mirrored
        VpnRuntime.engineFilesWaiting = waiting
        // A changed provider that the running core reads from its mirror: reloaded at once (mihomo re-reads a file provider on PUT).
        if (VpnRuntime.status == VpnRuntime.Status.ON) {
            for (entry in changed) {
                val key = "${entry.kind}/${entry.key}"
                if (key !in VpnRuntime.engineFilesInRun) continue
                val path = (if (entry.kind == "proxy-provider") "/providers/proxies/" else "/providers/rules/") + MihomoApi.encode(entry.key)
                VpnController.call("PUT", path)
            }
        }
        VpnRuntime.notifyChanged()
    }

    /** Downloads one file into `<local>.part` (resumed when the part is of the same version), checks its SHA-256, then renames it into place. */
    private fun download(base: String, cookie: String?, entry: EngineFiles.Entry, local: File, networkType: String): Boolean {
        local.parentFile?.mkdirs()
        val part = File(local.path + ".part")
        val partOf = File(local.path + ".part.sha")
        if (part.isFile && (!partOf.isFile || partOf.readText() != entry.sha256)) part.delete()
        partOf.writeText(entry.sha256)
        val url = base.trimEnd('/') + "/api/android-app/vpn-file?name=" + URLEncoder.encode(entry.name, "UTF-8")
        var bytes = 0L
        try {
            val connection = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 10_000
                readTimeout = 30_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", userAgent())
                if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                if (part.length() > 0) {
                    setRequestProperty("Range", "bytes=${part.length()}-")
                    setRequestProperty("If-Range", "\"${entry.sha256}\"")
                }
            }
            try {
                val code = connection.responseCode
                if (code != 200 && code != 206) return false
                java.io.FileOutputStream(part, code == 206).use { out ->
                    connection.inputStream.use { input ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                            bytes += n
                            if (part.length() > entry.size) return false
                        }
                    }
                }
            } finally { connection.disconnect() }
        } catch (e: Exception) {
            PowerCounters.count(PowerCounts.FILE_BYTES + networkType, bytes)
            return false // the part stays for the next try
        }
        PowerCounters.count(PowerCounts.FILE_BYTES + networkType, bytes)
        shaCache.remove(part.path)
        if (sha256(part) != entry.sha256) { part.delete(); partOf.delete(); return false }
        if (!part.renameTo(local)) return false
        partOf.delete()
        PowerCounters.count(PowerCounts.FILES_MIRRORED)
        return true
    }
}
