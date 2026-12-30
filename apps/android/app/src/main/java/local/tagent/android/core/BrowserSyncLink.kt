package local.tagent.android.core

// The link the phone browser syncs its bookmarks with ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md): the app's main process,
// which is signed in, asks the engine for a token that is good for bookmark sync only and leaves it, with the engine's address, in a private file that the
// browser's process reads. The browser never reads the login cookie.
object BrowserSyncLink {
    /** In the app's files folder; the browser reads the same name (EngineTransport.kt). */
    const val FILE = "browser_sync_link.json"

    /** What the browser is told; OK: the file is up to date. */
    const val OK = "ok"
    const val SIGNED_OUT = "signed-out"
    const val UNREACHABLE = "unreachable"
    const val OLD = "old"

    data class Link(val base: String, val token: String, val engine: String)

    /** What names the engine whatever address is used: its id, or the first address of one that was typed by hand. */
    fun engineKey(engine: SavedEngine): String = engine.id.ifEmpty { engine.primaryUrl }

    fun tokenUrl(base: String): String = base.trimEnd('/') + "/api/android-app/browser-bookmarks/token"

    fun tokenBody(device: String, name: String): String = Json.write(linkedMapOf("device" to device, "name" to name))

    fun write(link: Link): String = Json.write(linkedMapOf("base" to link.base, "token" to link.token, "engine" to link.engine))

    fun read(text: String?): Link? {
        val value = try { text?.let { Json.parse(it) } as? Map<*, *> } catch (e: JsonException) { null } ?: return null
        val base = value["base"] as? String ?: return null
        val token = value["token"] as? String ?: return null
        val engine = value["engine"] as? String ?: return null
        return if (token.isEmpty()) null else Link(base, token, engine)
    }

    /**
     * The file that needs no request: the one kept for this engine, with the address that answers now. Null: a token must be asked for (no file, another
     * engine's, or [renew] because the person turned the switch on again).
     */
    fun keep(kept: Link?, engine: String, base: String, renew: Boolean): Link? =
        if (renew || kept == null || kept.engine != engine) null else kept.copy(base = base)

    /** The token of the engine's answer, or null. */
    fun tokenOf(body: String?): String? = try {
        ((body?.let { Json.parse(it) } as? Map<*, *>)?.get("token") as? String)?.takeIf { it.isNotEmpty() }
    } catch (e: JsonException) {
        null
    }

    /** The state for an answer that gave no token; 404: an engine without the route. */
    fun failure(status: Int?): String = when (status) {
        null -> UNREACHABLE
        401, 409 -> SIGNED_OUT
        404 -> OLD
        else -> UNREACHABLE
    }
}
