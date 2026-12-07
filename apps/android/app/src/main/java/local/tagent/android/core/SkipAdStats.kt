package local.tagent.android.core

// What the skipping of splash ads and pop-ups remembers on this phone: how many times it acted in each app, and when last. Nothing else: no screen text, no
// node, no address. These counts are kept per device on purpose ("One experience on every device and engine" in AGENTS.md: what describes the apps installed
// on this phone, and what happened on it, is allowed to stay on the phone); the rule sets, their switches and the list of apps where skipping is off are
// shared by the engine (services/android-skip-rules.js) and are not kept here. The storage is injected (a file of its own in SharedPreferences on the
// phone, a map in the unit tests).

/** The counts of one app: splash ads skipped, pop-ups closed, and the time (milliseconds since 1970) of the last action. */
data class AppSkips(val packageName: String, val ads: Int, val popups: Int, val lastMs: Long) {
    val total: Int get() = ads + popups
}

/** The state for the settings screen: the counts of every app where it acted, the one acted most recently first. */
data class SkipSnapshot(val ads: Int, val popups: Int, val apps: List<AppSkips>)

class SkipAdStats(private val store: KeyValueStore) {
    companion object {
        // Stored in the app's own preferences file for this feature (PrefsStore("tagent_skipads")), apart from the engine and the login.
        const val APPS_KEY = "tagent.skipads.apps.v2"
        /** The apps kept: when more would be, the one that acted longest ago goes. */
        const val MAX_APPS = 200
    }

    private fun read(): MutableMap<String, AppSkips> {
        val text = store.getString(APPS_KEY) ?: return LinkedHashMap()
        val map = try {
            Json.parse(text) as? Map<*, *>
        } catch (e: JsonException) {
            null
        } ?: return LinkedHashMap()
        val out = LinkedHashMap<String, AppSkips>()
        for ((key, value) in map) {
            val name = key as? String ?: continue
            if (!SkipRules.isPackageName(name)) continue
            val item = value as? Map<*, *> ?: continue
            val ads = (item["n"] as? Double)?.toInt()?.takeIf { it >= 0 } ?: 0
            val popups = (item["p"] as? Double)?.toInt()?.takeIf { it >= 0 } ?: 0
            val last = (item["t"] as? Double)?.toLong()?.takeIf { it >= 0 } ?: 0L
            out[name] = AppSkips(name, ads, popups, last)
            if (out.size >= MAX_APPS) break
        }
        return out
    }

    private fun write(map: Map<String, AppSkips>) {
        store.putString(APPS_KEY, Json.write(map.mapValues { (_, app) -> linkedMapOf("n" to app.ads, "p" to app.popups, "t" to app.lastMs) }))
    }

    /** The service acted in `packageName`: a splash skip (`popup` false) or a pop-up action. */
    fun record(packageName: String, popup: Boolean, nowMs: Long) {
        if (!SkipRules.isPackageName(packageName)) return
        val map = read()
        val before = map[packageName] ?: AppSkips(packageName, 0, 0, 0)
        map[packageName] = if (popup) before.copy(popups = before.popups + 1, lastMs = nowMs) else before.copy(ads = before.ads + 1, lastMs = nowMs)
        while (map.size > MAX_APPS) {
            val oldest = map.values.minByOrNull { it.lastMs } ?: break
            map.remove(oldest.packageName)
        }
        write(map)
    }

    fun snapshot(): SkipSnapshot {
        val apps = read().values.sortedByDescending { it.lastMs }
        return SkipSnapshot(apps.sumOf { it.ads }, apps.sumOf { it.popups }, apps)
    }

    /** Back to zero: the list of apps is emptied too (an app that did something again comes back into it). */
    fun reset() {
        store.remove(APPS_KEY)
    }
}
