package local.tagent.android.browser.core

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.security.MessageDigest

// Bookmark sync with T-Agent ("Bookmark sync of the phone browser" in docs/design/browser-app-data.md). Pure: the network and the link to the app's main
// process are a SyncTransport, the threads are two functions, what is remembered is a SyncState.

/** Where to sync and with which token, as the app's main process left it. [engine] names the engine whatever address is used. */
data class SyncLink(val base: String, val token: String, val engine: String)

/** Why the last sync did not work, or SYNCED. NEVER: no sync has ended yet. */
enum class SyncStatus { NEVER, SYNCED, SIGNED_OUT, UNREACHABLE, OLD, REMOVED }

sealed class LinkResult {
    data class Ok(val link: SyncLink) : LinkResult()
    data class Failed(val status: SyncStatus) : LinkResult()
}

/** An HTTP answer; null from the transport means the engine did not answer. */
data class SyncAnswer(val status: Int, val body: String)

interface SyncTransport {
    /** Has the main process bring the link up to date ([renew]: ask for a new token) and reads it. */
    fun link(renew: Boolean): LinkResult
    fun read(link: SyncLink): SyncAnswer?
    fun send(link: SyncLink, body: String): SyncAnswer?
}

interface SyncState {
    var on: Boolean
    var removed: Boolean
    /** The next sync asks for a new token (the switch was turned on again). */
    var renew: Boolean
    var status: SyncStatus
    var syncedAt: Long
    /** The engine's version of the set at the last sync. */
    var version: String
    /** Which engine and token the last sync was with: another one gets every record. */
    var fingerprint: String
}

private const val BATCH_BYTES = 2 * 1024 * 1024

fun encodeRecord(record: Bookmark): JSONObject = JSONObject().apply {
    put("id", record.id)
    put("kind", if (record.folder) "folder" else "bookmark")
    put("parentId", record.parentId)
    put("position", record.position)
    put("title", record.title)
    if (!record.folder) put("url", record.url)
    put("addedAt", record.addedAt)
    put("updatedAt", record.updatedAt)
    if (record.deleted) put("deleted", true)
}

/** Null for what the phone cannot keep: the two top folders, an unknown kind, or an address that is not a web page (the desktop's internal pages). */
fun decodeRecord(value: JSONObject): Bookmark? {
    val id = value.optString("id")
    val kind = value.optString("kind")
    if (id.isEmpty() || id.length > 80 || isRoot(id) || (kind != "folder" && kind != "bookmark")) return null
    val folder = kind == "folder"
    val url = if (folder) "" else value.optString("url")
    if (!folder && !isWebUrl(url)) return null
    val position = value.optDouble("position", 0.0)
    return Bookmark(
        id, folder, value.optString("parentId").ifEmpty { OTHER }, if (position.isFinite()) position else 0.0, value.optString("title"), url,
        value.optLong("addedAt"), value.optLong("updatedAt"), value.optBoolean("deleted"),
    )
}

/** Request bodies of at most [limit] bytes of records each; only the last one asks for the engine's set back. At least one. */
fun batches(records: List<Bookmark>, limit: Int = BATCH_BYTES): List<String> {
    val groups = mutableListOf(JSONArray())
    var size = 0
    for (record in records) {
        val json = encodeRecord(record)
        val bytes = json.toString().toByteArray(Charsets.UTF_8).size + 1
        if (size + bytes > limit && groups.last().length() > 0) { groups.add(JSONArray()); size = 0 }
        groups.last().put(json)
        size += bytes
    }
    return groups.mapIndexed { index, group -> JSONObject().put("records", group).put("reply", index == groups.lastIndex).toString() }
}

fun fingerprint(link: SyncLink): String =
    MessageDigest.getInstance("SHA-256").digest((link.engine + "\n" + link.token).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

private class Failed(val status: SyncStatus) : Exception()
private class Refused(val link: SyncLink) : Exception()

/**
 * One sync at a time; a call while one runs makes another one after it. Bookmarks and [state] are touched only on the main thread ([main]), requests only
 * on [worker]. A request that fails changes nothing, so every local change is sent again next time.
 */
class BookmarkSync(
    private val bookmarks: Bookmarks,
    private val state: SyncState,
    private val transport: SyncTransport,
    private val worker: (() -> Unit) -> Unit,
    private val main: (() -> Unit) -> Unit,
    /** The bookmarks changed, or the status did. */
    private val changed: (bookmarks: Boolean) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private var running = false
    private var again = false
    private var generation = 0

    /** The switch. Turning it on again asks for a new token, also after the phone was removed in T-Agent. */
    fun setOn(on: Boolean) {
        if (on == state.on) return
        generation++
        state.on = on
        if (on) {
            state.removed = false
            state.renew = true
            state.fingerprint = ""
            state.version = ""
            state.status = SyncStatus.NEVER
        }
        changed(false)
        if (on) sync()
    }

    fun sync() {
        if (!state.on || state.removed) return
        if (running) { again = true; return }
        running = true
        val started = generation
        val renew = state.renew
        worker {
            try {
                connect(started, renew, retried = false)
            } catch (e: Failed) {
                main { finish(started, e.status) }
            } catch (e: Exception) {
                main { finish(started, SyncStatus.UNREACHABLE) }
            }
        }
    }

    // On the worker: the link and the engine's version.
    private fun connect(started: Int, renew: Boolean, retried: Boolean) {
        val link = when (val result = transport.link(renew)) {
            is LinkResult.Ok -> result.link
            is LinkResult.Failed -> throw Failed(result.status)
        }
        try {
            val version = JSONObject(ok(link, transport.read(link)).body).getString("version")
            main { plan(started, link, version, retried) }
        } catch (e: Refused) {
            refused(started, e.link, retried)
        }
    }

    // The token was refused: the main process may have just written another one; if not, the phone was removed in T-Agent.
    private fun refused(started: Int, link: SyncLink, retried: Boolean) {
        val current = transport.link(false)
        if (!retried && current is LinkResult.Ok && current.link.token != link.token) return connect(started, false, retried = true)
        if (current is LinkResult.Failed) throw Failed(current.status)
        throw Failed(SyncStatus.REMOVED)
    }

    private fun ok(link: SyncLink, answer: SyncAnswer?): SyncAnswer = when (answer?.status) {
        200 -> answer
        401 -> throw Refused(link)
        404 -> throw Failed(SyncStatus.OLD)
        else -> throw Failed(SyncStatus.UNREACHABLE)
    }

    // On the main thread: what to send, if anything.
    private fun plan(started: Int, link: SyncLink, version: String, retried: Boolean) {
        if (started != generation) return finish(started, null)
        state.renew = false
        val print = fingerprint(link)
        val whole = state.fingerprint != print
        val records = bookmarks.export(onlyChanged = !whole)
        if (!whole && records.isEmpty() && version == state.version) return finish(started, SyncStatus.SYNCED)
        val bodies = batches(records)
        worker {
            try {
                var last: SyncAnswer? = null
                for (body in bodies) last = ok(link, transport.send(link, body))
                val reply = JSONObject(last!!.body)
                val list = reply.getJSONArray("records")
                val remote = (0 until list.length()).mapNotNull { decodeRecord(list.getJSONObject(it)) }
                val next = reply.getString("version")
                main { apply(started, print, next, remote) }
            } catch (e: Refused) {
                try {
                    refused(started, e.link, retried)
                } catch (failed: Failed) {
                    main { finish(started, failed.status) }
                } catch (other: Exception) {
                    main { finish(started, SyncStatus.UNREACHABLE) }
                }
            } catch (e: Failed) {
                main { finish(started, e.status) }
            } catch (e: JSONException) {
                main { finish(started, SyncStatus.UNREACHABLE) }
            } catch (e: Exception) {
                main { finish(started, SyncStatus.UNREACHABLE) }
            }
        }
    }

    private fun apply(started: Int, print: String, version: String, remote: List<Bookmark>) {
        if (started != generation) return finish(started, null)
        val differs = bookmarks.applyRemote(remote)
        state.fingerprint = print
        state.version = version
        if (differs) changed(true)
        finish(started, SyncStatus.SYNCED)
    }

    private fun finish(started: Int, status: SyncStatus?) {
        running = false
        if (started == generation && status != null && state.on) {
            if (status == SyncStatus.SYNCED) state.syncedAt = now()
            if (status == SyncStatus.REMOVED) state.removed = true
            state.status = status
            changed(false)
        }
        if (again) { again = false; sync() }
    }
}
