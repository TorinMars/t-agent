package local.tagent.android.browser.data

import android.content.Context
import local.tagent.android.browser.core.SyncState
import local.tagent.android.browser.core.SyncStatus
import local.tagent.android.browser.core.searchTemplate

class Settings(context: Context) : SyncState {
    private val prefs = context.getSharedPreferences("tagent_browser", Context.MODE_PRIVATE)

    var searchEngine: String
        get() = prefs.getString("searchEngine", "google")!!
        set(value) = prefs.edit().putString("searchEngine", value).apply()

    var customSearch: String
        get() = prefs.getString("customSearch", "")!!
        set(value) = prefs.edit().putString("customSearch", value).apply()

    val searchTemplate: String get() = searchTemplate(searchEngine, customSearch)

    // Bookmark sync with T-Agent (core/BookmarkSync.kt): the switch "Sync bookmarks with T-Agent" (on by default) and what the last sync knew. Per device on
    // purpose: it is about this phone's copy.
    override var on: Boolean
        get() = prefs.getBoolean("sync.on", true)
        set(value) = prefs.edit().putBoolean("sync.on", value).apply()
    override var removed: Boolean
        get() = prefs.getBoolean("sync.removed", false)
        set(value) = prefs.edit().putBoolean("sync.removed", value).apply()
    override var renew: Boolean
        get() = prefs.getBoolean("sync.renew", false)
        set(value) = prefs.edit().putBoolean("sync.renew", value).apply()
    override var status: SyncStatus
        get() = SyncStatus.entries.firstOrNull { it.name == prefs.getString("sync.status", "") } ?: SyncStatus.NEVER
        set(value) = prefs.edit().putString("sync.status", value.name).apply()
    override var syncedAt: Long
        get() = prefs.getLong("sync.at", 0)
        set(value) = prefs.edit().putLong("sync.at", value).apply()
    override var version: String
        get() = prefs.getString("sync.version", "")!!
        set(value) = prefs.edit().putString("sync.version", value).apply()
    override var fingerprint: String
        get() = prefs.getString("sync.fingerprint", "")!!
        set(value) = prefs.edit().putString("sync.fingerprint", value).apply()
}
