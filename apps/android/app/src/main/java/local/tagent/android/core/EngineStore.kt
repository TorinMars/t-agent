package local.tagent.android.core

// The engine the app is paired with and the settings of this phone. The storage is injected (SharedPreferences on the phone, a map in the
// unit tests). The one-time sign-in code is never part of what is saved; the login itself lives in the web view's cookies.

/** What the app needs of a key-value store (SharedPreferences implements it through a small adapter). */
interface KeyValueStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
    fun getBoolean(key: String, default: Boolean): Boolean
    fun putBoolean(key: String, value: Boolean)
    fun remove(key: String)
}

class MemoryStore : KeyValueStore {
    private val values = HashMap<String, Any>()
    override fun getString(key: String): String? = values[key] as? String
    override fun putString(key: String, value: String) { values[key] = value }
    override fun getBoolean(key: String, default: Boolean): Boolean = values[key] as? Boolean ?: default
    override fun putBoolean(key: String, value: Boolean) { values[key] = value }
    override fun remove(key: String) { values.remove(key) }
    fun size(): Int = values.size
}

data class SavedEngine(
    val name: String,
    /** The engine's instance id; empty when the person typed the address by hand. */
    val id: String,
    /** The addresses in the order to try them. */
    val urls: List<String>,
    val linked: List<LinkedEngine>,
) {
    /** The same engine with everything checked again (what was saved may be from another version or damaged); null when nothing usable is left. */
    fun sanitized(): SavedEngine? {
        val cleanTitle = Pairing.cleanName(name) ?: return null
        if (id.isNotEmpty() && !Pairing.isValidEngineId(id)) return null
        val good = cleanUrls(urls)
        if (good.isEmpty()) return null
        val others = ArrayList<LinkedEngine>()
        for (entry in linked.take(4)) {
            val linkedName = Pairing.cleanName(entry.name) ?: continue
            if (!Pairing.isValidEngineId(entry.id)) continue
            val linkedUrls = cleanUrls(entry.urls)
            if (linkedUrls.isNotEmpty()) others.add(LinkedEngine(linkedName, entry.id, linkedUrls))
        }
        return SavedEngine(cleanTitle, id, good, others)
    }

    /** The first address, where the page is loaded first. */
    val primaryUrl: String get() = urls.first()

    companion object {
        fun fromLink(link: PairingLink) = SavedEngine(link.name, link.id, link.urls, link.linked)

        /** An engine the person typed the address of; its name is the host until the page says more. */
        fun manual(url: String) = SavedEngine((Urls.parse(url)?.host ?: url).take(80), "", listOf(url), emptyList())

        /** A linked engine taken as the one to use for now; the engine it replaces stays reachable as a linked one. */
        fun taking(linkedEngine: LinkedEngine, previous: SavedEngine): SavedEngine {
            val others = previous.linked.filter { it.id != linkedEngine.id || it.name != linkedEngine.name }.toMutableList()
            others.add(LinkedEngine(previous.name, previous.id, previous.urls))
            return SavedEngine(linkedEngine.name, linkedEngine.id, linkedEngine.urls, others)
        }

        private fun cleanUrls(urls: List<String>): List<String> {
            val good = ArrayList<String>()
            for (url in urls) {
                val clean = Urls.validatedBase(url)
                if (clean != null && !good.contains(clean)) good.add(clean)
                if (good.size == 6) break
            }
            return good
        }

        fun encode(engine: SavedEngine): String = Json.write(
            linkedMapOf(
                "name" to engine.name,
                "id" to engine.id,
                "urls" to engine.urls,
                "linked" to engine.linked.map { linkedMapOf("name" to it.name, "id" to it.id, "urls" to it.urls) },
            ),
        )

        /** Null when the text is not a saved engine (damaged, from another version). Not yet sanitized. */
        fun decode(text: String): SavedEngine? {
            val parsed = try {
                Json.parse(text)
            } catch (e: JsonException) {
                return null
            }
            val obj = parsed as? Map<*, *> ?: return null
            val name = obj["name"] as? String ?: return null
            val id = obj["id"] as? String ?: return null
            val urls = (obj["urls"] as? List<*>)?.map { it as? String ?: return null } ?: return null
            val linked = ArrayList<LinkedEngine>()
            for (entry in (obj["linked"] as? List<*>) ?: emptyList<Any?>()) {
                val item = entry as? Map<*, *> ?: return null
                val linkedUrls = (item["urls"] as? List<*>)?.map { it as? String ?: return null } ?: return null
                linked.add(LinkedEngine(item["name"] as? String ?: return null, item["id"] as? String ?: return null, linkedUrls))
            }
            return SavedEngine(name, id, urls, linked)
        }
    }
}

class EngineStore(private val store: KeyValueStore) {
    companion object {
        const val ENGINE_KEY = "tagent.engine.v1"
        const val LOCK_KEY = "tagent.lock.enabled"
        const val AUTO_INSTALL_KEY = "tagent.update.autoInstall"
        const val NOTIFY_ENABLED_KEY = "tagent.notify.enabled"
        const val NOTIFY_SEQ_KEY = "tagent.notify.seq"
        const val NOTIFY_BASE_KEY = "tagent.notify.base"
        const val NOTIFY_SIGN_IN_KEY = "tagent.notify.needsSignIn"
        const val NOTIFY_ASKED_KEY = "tagent.notify.permissionAsked"
    }

    val engine: SavedEngine?
        get() = store.getString(ENGINE_KEY)?.let { SavedEngine.decode(it) }?.sanitized()

    /** Saves the engine after checking it; false when nothing usable is left (nothing is written then). */
    fun save(engine: SavedEngine): Boolean {
        val clean = engine.sanitized() ?: return false
        store.putString(ENGINE_KEY, SavedEngine.encode(clean))
        return true
    }

    fun clearEngine() = store.remove(ENGINE_KEY)

    var lockEnabled: Boolean
        get() = store.getBoolean(LOCK_KEY, false)
        set(value) = store.putBoolean(LOCK_KEY, value)

    /**
     * The switch "Install updates automatically" of App settings: on by default. Per device on purpose (the reason of "One experience on every
     * device and engine" in AGENTS.md): it controls how the app installed on THIS phone is replaced, which is tied to this device and to what
     * Android allows it. It stays when the person signs out (it is about the phone, not the login).
     */
    var autoInstallUpdates: Boolean
        get() = store.getBoolean(AUTO_INSTALL_KEY, true)
        set(value) = store.putBoolean(AUTO_INSTALL_KEY, value)

    /** The switch "Notifications" of App settings: on after the sign-in. */
    var notificationsEnabled: Boolean
        get() = store.getBoolean(NOTIFY_ENABLED_KEY, true)
        set(value) = store.putBoolean(NOTIFY_ENABLED_KEY, value)

    /** The highest seq of the engine's notices that were handled (null: none yet, the first poll joins at the present). */
    var notifySeq: Long?
        get() = store.getString(NOTIFY_SEQ_KEY)?.toLongOrNull()?.takeIf { it >= 0 }
        set(value) = if (value == null) store.remove(NOTIFY_SEQ_KEY) else store.putString(NOTIFY_SEQ_KEY, value.toString())

    /** The address of the engine that answered the last poll (the next poll starts there). */
    var notifyBase: String?
        get() = store.getString(NOTIFY_BASE_KEY)?.let { Urls.validatedBase(it) }
        set(value) = if (value == null) store.remove(NOTIFY_BASE_KEY) else store.putString(NOTIFY_BASE_KEY, value)

    /** The engine said the login is gone: the live connection stays off until the person signs in again. */
    var notifyNeedsSignIn: Boolean
        get() = store.getBoolean(NOTIFY_SIGN_IN_KEY, false)
        set(value) = store.putBoolean(NOTIFY_SIGN_IN_KEY, value)

    /** The notification permission of Android 13 was asked for once (answered either way). */
    var notifyPermissionAsked: Boolean
        get() = store.getBoolean(NOTIFY_ASKED_KEY, false)
        set(value) = store.putBoolean(NOTIFY_ASKED_KEY, value)

    /** Sign out: the engine, the lock setting and everything of the notifications go. */
    fun wipe() {
        clearEngine()
        store.remove(LOCK_KEY)
        for (key in listOf(NOTIFY_ENABLED_KEY, NOTIFY_SEQ_KEY, NOTIFY_BASE_KEY, NOTIFY_SIGN_IN_KEY, NOTIFY_ASKED_KEY)) store.remove(key)
    }
}
