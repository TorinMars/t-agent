package local.tagent.android.browser.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class State : SyncState {
    override var on = true
    override var removed = false
    override var renew = false
    override var status = SyncStatus.NEVER
    override var syncedAt = 0L
    override var version = ""
    override var fingerprint = ""
}

/** An engine of its own: the newer updatedAt wins and it keeps what it had on a tie. */
private class Engine : SyncTransport {
    val records = linkedMapOf<String, JSONObject>()
    var link = SyncLink("https://engine.example", "t1", "engine-1")
    var linkFailure: SyncStatus? = null
    var status = 200
    var reachable = true
    var posts = 0
    var sent = mutableListOf<List<String>>()
    var validToken = "t1"
    var renews = 0
    /** Runs while a request is in flight. */
    var during: () -> Unit = {}

    override fun link(renew: Boolean): LinkResult {
        if (renew) { renews++; validToken = "t$renews-new"; link = link.copy(token = validToken) }
        return linkFailure?.let { LinkResult.Failed(it) } ?: LinkResult.Ok(link)
    }

    private fun version() = records.values.joinToString { it.toString() }.hashCode().toString()

    private fun answer(link: SyncLink, body: () -> String): SyncAnswer? {
        if (!reachable) return null
        if (link.token != validToken) return SyncAnswer(401, "{}")
        return SyncAnswer(status, if (status == 200) body() else "{}")
    }

    override fun read(link: SyncLink) = answer(link) { JSONObject().put("version", version()).toString() }

    override fun send(link: SyncLink, body: String) = answer(link) {
        posts++
        val request = JSONObject(body)
        val list = request.getJSONArray("records")
        val ids = mutableListOf<String>()
        for (i in 0 until list.length()) {
            val record = list.getJSONObject(i)
            ids.add(record.getString("id"))
            val old = records[record.getString("id")]
            if (old == null || record.getLong("updatedAt") > old.getLong("updatedAt")) records[record.getString("id")] = record
        }
        sent.add(ids)
        during()
        val reply = JSONObject().put("version", version())
        if (request.getBoolean("reply")) reply.put("records", JSONArray(records.values.toList()))
        reply.toString()
    }

    fun put(record: Bookmark) { records[record.id] = encodeRecord(record) }
}

class BookmarkSyncTest {
    private var time = 10_000L
    private var id = 0
    private val state = State()
    private val engine = Engine()
    private val saved = mutableMapOf<String, Bookmark>()
    private val marks = Bookmarks(emptyList(), { saved[it.id] = it.copy() }, { time++ }, { "bk_${++id}" })
    private var changes = 0
    private val sync = BookmarkSync(marks, state, engine, { it() }, { it() }, { if (it) changes++ }, { time })

    private fun remote(id: String, title: String = id, parent: String = BAR, updatedAt: Long = time, folder: Boolean = false, deleted: Boolean = false) =
        Bookmark(id, folder, parent, 1024.0, title, if (folder) "" else "https://$id.example/", 1, updatedAt, deleted)

    @Test fun theFirstSyncSendsEverythingAndTakesTheEnginesSet() {
        val mine = marks.add("mine", "https://mine.example/")!!
        engine.put(remote("theirs"))
        sync.sync()
        assertEquals(SyncStatus.SYNCED, state.status)
        assertEquals(listOf(mine.id), engine.sent.single())
        assertEquals("theirs", marks.get("theirs")!!.title)
        assertFalse(saved[mine.id]!!.dirty)
        assertEquals(1, changes)
    }

    @Test fun nothingChangedMeansNoPost() {
        marks.add("mine", "https://mine.example/")
        sync.sync()
        sync.sync()
        assertEquals(1, engine.posts)
        // A change on the engine brings one again, with nothing of the phone's.
        engine.put(remote("new"))
        sync.sync()
        assertEquals(2, engine.posts)
        assertEquals(emptyList<String>(), engine.sent.last())
    }

    @Test fun onlyLocalChangesAreSentAfterTheFirstSync() {
        marks.add("a", "https://a.example/")
        val b = marks.add("b", "https://b.example/")!!
        sync.sync()
        marks.update(b.id, "b2", b.url, BAR)
        sync.sync()
        assertEquals(listOf(b.id), engine.sent.last())
        assertEquals("b2", engine.records[b.id]!!.getString("title"))
    }

    @Test fun anEditWhileTheRequestIsInFlightIsKeptAndSentNext() {
        val mine = marks.add("mine", "https://mine.example/")!!
        engine.during = {
            engine.during = {}
            marks.update(mine.id, "edited meanwhile", mine.url, BAR)
        }
        sync.sync()
        assertEquals("edited meanwhile", marks.get(mine.id)!!.title)
        assertTrue(saved[mine.id]!!.dirty)
        sync.sync()
        assertEquals("edited meanwhile", engine.records[mine.id]!!.getString("title"))
        assertFalse(saved[mine.id]!!.dirty)
    }

    @Test fun aFailedRequestLosesNothing() {
        val mine = marks.add("mine", "https://mine.example/")!!
        engine.reachable = false
        sync.sync()
        assertEquals(SyncStatus.UNREACHABLE, state.status)
        engine.reachable = true
        engine.status = 500
        sync.sync()
        assertEquals(SyncStatus.UNREACHABLE, state.status)
        engine.status = 200
        sync.sync()
        assertEquals(listOf(mine.id), engine.sent.single())
    }

    @Test fun theNewerWinsAndATieIsTheEngines() {
        val a = marks.add("local", "https://a.example/")!!
        engine.put(a.copy(title = "engine", dirty = false))
        sync.sync()
        assertEquals("engine", marks.get(a.id)!!.title)
    }

    @Test fun deletionsTravelBothWays() {
        val a = marks.add("a", "https://a.example/")!!
        engine.put(remote("b"))
        sync.sync()
        marks.delete(a.id)
        engine.put(remote("b", deleted = true, updatedAt = time + 100))
        sync.sync()
        assertTrue(engine.records[a.id]!!.getBoolean("deleted"))
        assertNull(marks.get("b"))
    }

    @Test fun theDesktopsRulesOfTheTreeHold() {
        engine.put(remote("orphan", parent = "gone"))
        engine.put(remote("x", folder = true, parent = "y"))
        engine.put(remote("y", folder = true, parent = "x"))
        engine.put(remote("bar", folder = true))
        sync.sync()
        assertEquals(OTHER, marks.get("orphan")!!.parentId)
        assertEquals(OTHER, marks.get("x")!!.parentId)
        assertEquals("x", marks.get("y")!!.parentId)
        assertNull(marks.get("bar"))
        val before = changes
        sync.sync()
        assertEquals(before, changes)
    }

    @Test fun anotherEngineGetsEveryRecord() {
        val a = marks.add("a", "https://a.example/")!!
        sync.sync()
        engine.records.clear()
        engine.link = engine.link.copy(engine = "engine-2")
        sync.sync()
        assertEquals(listOf(a.id), engine.sent.last())
        assertTrue(engine.records.containsKey(a.id))
    }

    @Test fun aPhoneRemovedInTAgentStopsUntilTheSwitchIsTurnedOnAgain() {
        marks.add("a", "https://a.example/")
        sync.sync()
        engine.validToken = "revoked"
        sync.sync()
        assertEquals(SyncStatus.REMOVED, state.status)
        assertTrue(state.removed)
        val posts = engine.posts
        sync.sync()
        assertEquals(posts, engine.posts)
        assertEquals(0, engine.renews)
        sync.setOn(false)
        sync.setOn(true)
        assertEquals(1, engine.renews)
        assertEquals(SyncStatus.SYNCED, state.status)
        assertFalse(state.removed)
    }

    @Test fun aNewTokenWrittenByTheMainProcessIsTriedOnce() {
        marks.add("a", "https://a.example/")
        var first = true
        val flaky = object : SyncTransport by engine {
            override fun link(renew: Boolean): LinkResult {
                val result = engine.link(renew)
                if (first) { first = false; return LinkResult.Ok(engine.link.copy(token = "stale")) }
                return result
            }
        }
        val other = BookmarkSync(marks, state, flaky, { it() }, { it() }, {}, { time })
        other.sync()
        assertEquals(SyncStatus.SYNCED, state.status)
        assertFalse(state.removed)
    }

    @Test fun whyItDoesNotWorkIsSaid() {
        engine.linkFailure = SyncStatus.SIGNED_OUT
        sync.sync()
        assertEquals(SyncStatus.SIGNED_OUT, state.status)
        engine.linkFailure = null
        engine.status = 404
        sync.sync()
        assertEquals(SyncStatus.OLD, state.status)
    }

    @Test fun offDoesNothing() {
        sync.setOn(false)
        marks.add("a", "https://a.example/")
        sync.sync()
        assertEquals(0, engine.posts)
    }

    @Test fun largeSetsGoInParts() {
        val records = (1..30).map { remote("r$it", "x".repeat(100)) }
        val bodies = batches(records, 1_000)
        assertTrue(bodies.size > 3)
        assertEquals(listOf(false, true).last(), JSONObject(bodies.last()).getBoolean("reply"))
        assertFalse(JSONObject(bodies.first()).getBoolean("reply"))
        assertEquals(30, bodies.sumOf { JSONObject(it).getJSONArray("records").length() })
        assertEquals(1, batches(emptyList()).size)
    }

    @Test fun foldersAreSentBeforeWhatTheyHold() {
        val outer = marks.addFolder("outer")!!
        val inner = marks.addFolder("inner", outer.id)!!
        val mark = marks.add("m", "https://m.example/", inner.id)!!
        assertEquals(listOf(outer.id, inner.id, mark.id), marks.export(false).map { it.id })
    }
}
