package local.tagent.android.core

/**
 * The list of subscriptions as the phone shows it ("Several subscriptions" and "The subscription in the app" in docs/design/android-vpn.md): the engine keeps the
 * list, shared with every linked engine, and which one the phones use. Only the decisions are here: the rows of a view, what a row can do, the checks of the form,
 * the addresses and bodies of the calls, and what carries over when the running core changes subscription. Addresses are secrets: none is in a row.
 */
object Subscriptions {
    const val DEFAULT_ID = "default"

    /** The same limit as the engine's check (services/vpn.js `SUB.nameChars`). */
    const val NAME_MAX = 60

    /** One entry of the engine's list. [hint] is the masked address the engine gives; [updatedAtMs] null while nothing was fetched. */
    data class Entry(
        val id: String,
        val name: String,
        val hasUrl: Boolean,
        val hint: String,
        val updateHours: Int,
        val inUse: Boolean,
        val updatedAtMs: Long?,
        val proxies: Int,
        val error: String?,
    ) {
        val isDefault: Boolean get() = id == DEFAULT_ID
    }

    /** The list part of a view of an engine that keeps several. */
    data class ListPart(val entries: List<Entry>, val inUse: String, val missing: Boolean, val max: Int, val changes: List<Subscription.Change>)

    /** What the second line of a row says. */
    sealed class State {
        object NoAddress : State()
        object NeverFetched : State()
        data class Failed(val message: String) : State()
        data class Fetched(val proxies: Int, val atMs: Long) : State()
    }

    enum class Action { EDIT, UPDATE, DELETE }

    /** [name] is null for the default: the screen gives it its own word. [canChoose] is false against an engine that keeps one subscription. */
    data class Row(val id: String, val name: String?, val hint: String, val state: State, val inUse: Boolean, val canChoose: Boolean, val actions: List<Action>)

    data class Screen(val rows: List<Row>, val canAdd: Boolean, val atLimit: Boolean, val missing: Boolean, val changes: List<Subscription.Change>)

    private val ID = Regex("^[a-z0-9][a-z0-9-]{1,23}$")

    /** The list of a view, or null for the view of an engine without it (no `subscriptions` field). A bad entry is dropped. */
    fun parseList(map: Map<*, *>): ListPart? {
        val list = map["subscriptions"] as? List<*> ?: return null
        val entries = list.mapNotNull { item ->
            val entry = item as? Map<*, *> ?: return@mapNotNull null
            val id = (entry["id"] as? String)?.takeIf { it == DEFAULT_ID || ID.matches(it) } ?: return@mapNotNull null
            val profile = entry["profile"] as? Map<*, *> ?: emptyMap<String, Any?>()
            Entry(
                id = id,
                name = (entry["name"] as? String).orEmpty().take(NAME_MAX * 2),
                hasUrl = entry["has_url"] != false,
                hint = (entry["hint"] as? String).orEmpty().take(Subscription.MAX_CHARS),
                updateHours = (entry["update_hours"] as? Double)?.toInt()?.takeIf { it in Subscription.HOURS } ?: Subscription.DEFAULT_HOURS,
                inUse = entry["in_use"] == true,
                updatedAtMs = (profile["updated_at"] as? Double)?.takeIf { it >= 0 }?.toLong(),
                proxies = (profile["proxies"] as? Double)?.toInt()?.coerceAtLeast(0) ?: 0,
                error = (profile["error"] as? String)?.replace('\n', ' ')?.take(300)?.takeIf { it.isNotEmpty() },
            )
        }
        val inUse = (map["app_subscription"] as? String)?.takeIf { id -> entries.any { it.id == id } } ?: DEFAULT_ID
        val max = (map["max"] as? Double)?.toInt()?.coerceAtLeast(1) ?: 20
        return ListPart(entries, inUse, map["app_subscription_missing"] == true, max, Subscription.parseChanges(map["app_changes"]))
    }

    private fun state(hasUrl: Boolean, updatedAtMs: Long?, proxies: Int, error: String?): State = when {
        !hasUrl -> State.NoAddress
        error != null -> State.Failed(error)
        updatedAtMs == null -> State.NeverFetched
        else -> State.Fetched(proxies, updatedAtMs)
    }

    private fun actions(isDefault: Boolean, hasUrl: Boolean): List<Action> = when {
        // The default is never deleted: its "Delete" removes the address, so there is nothing to do without one.
        isDefault && !hasUrl -> listOf(Action.EDIT)
        else -> listOf(Action.EDIT, Action.UPDATE, Action.DELETE)
    }

    /** The rows of the screen: the engine's list, or, for an engine that keeps one subscription, that one as the default. */
    fun screen(view: Subscription.View): Screen {
        val list = view.list
        if (list == null) {
            val row = Row(
                DEFAULT_ID, null, view.hint, state(view.hasSubscription, view.updatedAtMs, view.proxies, view.error), inUse = true, canChoose = false,
                actions = actions(isDefault = true, hasUrl = view.hasSubscription),
            )
            return Screen(listOf(row), canAdd = false, atLimit = false, missing = false, changes = view.changes)
        }
        val rows = list.entries.map { entry ->
            Row(
                entry.id, if (entry.isDefault) null else entry.name, entry.hint, state(entry.hasUrl, entry.updatedAtMs, entry.proxies, entry.error),
                inUse = entry.id == list.inUse, canChoose = true, actions = actions(entry.isDefault, entry.hasUrl),
            )
        }
        return Screen(rows, canAdd = true, atLimit = rows.size >= list.max, missing = list.missing, changes = list.changes)
    }

    /** What a confirmation before a deletion says. */
    enum class Removal { DEFAULT_ADDRESS, IN_USE, OTHER }

    fun removal(row: Row): Removal = when {
        row.id == DEFAULT_ID -> Removal.DEFAULT_ADDRESS
        row.inUse -> Removal.IN_USE
        else -> Removal.OTHER
    }

    /** Whether a tap on the row has something to choose: another one than the one in use, or the one in use while the screen still says the chosen one is gone. */
    fun choosable(row: Row, missing: Boolean): Boolean = row.canChoose && (!row.inUse || missing)

    // ---- The form ----

    enum class NameProblem { EMPTY, TOO_LONG, INVALID }

    /** A name as the engine keeps it: one line, spaces collapsed. */
    fun cleanName(text: String): String = text.replace(Regex("\\s+"), " ").trim()

    /** The engine's check of a name (services/vpn.js `checkName`), done before sending; null when it is good. */
    fun checkName(text: String): NameProblem? {
        val value = cleanName(text)
        return when {
            value.isEmpty() -> NameProblem.EMPTY
            value.codePointCount(0, value.length) > NAME_MAX -> NameProblem.TOO_LONG
            value.any { it.code < 0x20 || it.code == 0x7f } -> NameProblem.INVALID
            else -> null
        }
    }

    // ---- The calls (routes/vpn.js createVpnAppConfigRouter) ----

    fun listUrl(base: String): String = Subscription.configUrl(base) + "/subscriptions"
    fun entryUrl(base: String, id: String): String = listUrl(base) + "/" + id
    fun refreshUrl(base: String, id: String): String = entryUrl(base, id) + "/refresh"
    fun useUrl(base: String): String = Subscription.configUrl(base) + "/use"

    fun addBody(name: String, url: String, hours: Int?): String {
        val body = LinkedHashMap<String, Any?>()
        body["name"] = cleanName(name)
        body["url"] = url
        if (hours != null) body["update_hours"] = hours
        return Json.write(body)
    }

    /** Only what changed is sent (null: not changed), so an interval nobody chose stays the default. */
    fun editBody(name: String?, url: String?, hours: Int?): String {
        val body = LinkedHashMap<String, Any?>()
        if (name != null) body["name"] = cleanName(name)
        if (url != null) body["url"] = url
        if (hours != null) body["update_hours"] = hours
        return Json.write(body)
    }

    fun useBody(id: String): String = Json.write(mapOf("id" to id))

    /** The address in the answer of `GET /subscriptions/:id`, or null. */
    fun urlOf(text: String): String? = map(text)?.let { it["url"] as? String }?.take(Subscription.MAX_CHARS)

    /** Whether a refusal is about the name, so the form shows it under that field. */
    fun aboutName(text: String): Boolean = map(text)?.get("error") == "VPN_SUBSCRIPTION_NAME_INVALID"

    private fun map(text: String): Map<*, *>? = try {
        Json.parse(text) as? Map<*, *>
    } catch (e: JsonException) {
        null
    }

    // ---- The running core changes subscription ("The profile on the phone" in docs/design/android-vpn.md) ----

    /** The files of the core's folder that do not belong to one subscription: its cache of choices, the geo databases and the engine's mirror (checked by address). */
    private val SHARED_FILES = setOf("cache.db", "engine", "Country.mmdb", "geoip.metadb", "geoip.db", "GeoIP.dat", "GeoSite.dat", "ASN.mmdb")

    fun keptInHome(name: String): Boolean = name in SHARED_FILES

    /** The id of a profile answer's header: the default for an engine that sends none. */
    fun idOfHeader(header: String?): String = header?.takeIf { it == DEFAULT_ID || ID.matches(it) } ?: DEFAULT_ID

    /** The choices of the select groups of a running core: group -> proxy. */
    fun picksOf(groups: List<MihomoApi.Group>): Map<String, String> =
        groups.filter { it.selectable && it.now != null }.associate { it.name to it.now!! }

    /**
     * The choices to set when the core has just taken another subscription's profile: each select group goes to the proxy the person had there ([saved]) while it
     * is still a member, else to its first one, so nothing chosen in another subscription's group of the same name stays. Only the ones that need a change.
     */
    fun picksAfterSwitch(saved: Map<String, String>, groups: List<MihomoApi.Group>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for (group in groups) {
            if (!group.selectable || group.proxies.isEmpty()) continue
            val wanted = saved[group.name]?.takeIf { pick -> group.proxies.any { it.name == pick } } ?: group.proxies.first().name
            if (wanted != group.now) out[group.name] = wanted
        }
        return out
    }

    fun encodePicks(picks: Map<String, Map<String, String>>): String = Json.write(picks)

    fun decodePicks(text: String?): Map<String, Map<String, String>> {
        val root = text?.let { map(it) } ?: return emptyMap()
        return root.entries.mapNotNull { (id, groups) ->
            val picks = (groups as? Map<*, *>)?.entries?.mapNotNull { (group, proxy) -> if (group is String && proxy is String) group to proxy else null }
            if (id is String && picks != null) id to picks.toMap() else null
        }.toMap()
    }
}
