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
) {
    /** The same engine with everything checked again (what was saved may be from another version or damaged); null when nothing usable is left. */
    fun sanitized(): SavedEngine? {
        val cleanTitle = Pairing.cleanName(name) ?: return null
        if (id.isNotEmpty() && !Pairing.isValidEngineId(id)) return null
        val good = cleanUrls(urls)
        if (good.isEmpty()) return null
        return SavedEngine(cleanTitle, id, good)
    }

    /** The first address, where the page is loaded first. */
    val primaryUrl: String get() = urls.first()

    companion object {
        fun fromLink(link: PairingLink) = SavedEngine(link.name, link.id, link.urls)

        /** An engine the person typed the address of; its name is the host until the page says more. */
        fun manual(url: String) = SavedEngine((Urls.parse(url)?.host ?: url).take(80), "", listOf(url))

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
            ),
        )

        /**
         * Null when the text is not a saved engine (damaged, from another version). Not yet sanitized. The `linked` list an older version saved (the
         * engines it opened while this one was down) is ignored: the app knows one engine, the main engine, and the next save drops it.
         */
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
            return SavedEngine(name, id, urls)
        }
    }
}

class EngineStore(private val store: KeyValueStore) {
    companion object {
        const val ENGINE_KEY = "tagent.engine.v1"
        const val LOCK_KEY = "tagent.lock.enabled"
        const val AUTO_INSTALL_KEY = "tagent.update.autoInstall"
        const val EDGE_DRAWER_KEY = "tagent.edgeDrawer"
        const val AGENT_CHANGES_KEY = "tagent.agentChanges"
        const val NOTIFY_ENABLED_KEY = "tagent.notify.enabled"
        const val NOTIFY_SEQ_KEY = "tagent.notify.seq"
        const val NOTIFY_BASE_KEY = "tagent.notify.base"
        const val NOTIFY_SIGN_IN_KEY = "tagent.notify.needsSignIn"
        const val NOTIFY_ASKED_KEY = "tagent.notify.permissionAsked"
        const val MAIN_ONLY_KEY = "tagent.mainEngineOnly"
    }

    val engine: SavedEngine?
        get() = store.getString(ENGINE_KEY)?.let { SavedEngine.decode(it) }?.sanitized()

    /** Saves the engine after checking it; false when nothing usable is left (nothing is written then). */
    fun save(engine: SavedEngine): Boolean {
        val clean = engine.sanitized() ?: return false
        store.putString(ENGINE_KEY, SavedEngine.encode(clean))
        store.remove(MAIN_ONLY_KEY)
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

    /**
     * The switch "Left edge opens the task list" of App settings: off by default (the owner's decision, 2026-12-31: the left edge stays the system's Back,
     * and the page's swipe on its content brings out the task list). Per device on purpose ("One experience on every device and engine" in AGENTS.md):
     * whether a swipe from the edge means Back depends on this phone's navigation mode and its maker. It stays when the person signs out.
     */
    var edgeDrawer: Boolean
        get() = store.getBoolean(EDGE_DRAWER_KEY, false)
        set(value) = store.putBoolean(EDGE_DRAWER_KEY, value)

    /**
     * The switch "Let T-Agent agents change settings" of App settings ("Phone settings" in docs/design/phone-settings.md): on by default; off makes the
     * phone's settings read-only for agents, and no agent can turn it on. Per device on purpose: it guards this phone. It stays when the person signs out.
     */
    var agentChanges: Boolean
        get() = store.getBoolean(AGENT_CHANGES_KEY, true)
        set(value) = store.putBoolean(AGENT_CHANGES_KEY, value)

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

    /**
     * The name of the main engine when the engine of this app said it is not the main one (409 APP_MAIN_ENGINE_ONLY, [MainEngineOnly]): the app then
     * asks the person to sign in to the main engine. Cleared by an answer that works, a new sign-in ([save]) and sign out. Kept on this phone: it is
     * what this app's engine answered.
     */
    var mainEngineOnly: String?
        get() = store.getString(MAIN_ONLY_KEY)?.let { Pairing.cleanName(it) }
        set(value) {
            val clean = value?.let { Pairing.cleanName(it) }
            if (clean == null) store.remove(MAIN_ONLY_KEY) else store.putString(MAIN_ONLY_KEY, clean)
        }

    /** Sign out: the engine, the lock setting and everything of the notifications go. */
    fun wipe() {
        clearEngine()
        store.remove(MAIN_ONLY_KEY)
        store.remove(LOCK_KEY)
        for (key in listOf(NOTIFY_ENABLED_KEY, NOTIFY_SEQ_KEY, NOTIFY_BASE_KEY, NOTIFY_SIGN_IN_KEY, NOTIFY_ASKED_KEY)) store.remove(key)
    }
}
