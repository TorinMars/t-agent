package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The counts of the skipping of ads (core/SkipAdStats.kt): per package, a number of ads, a number of pop-ups and the last time. Nothing else is kept.
class SkipAdStatsTest {
    @Test
    fun countsPerAppAndTotals() {
        val stats = SkipAdStats(MemoryStore())
        assertEquals(SkipSnapshot(0, 0, emptyList()), stats.snapshot())
        stats.record("com.a.app", popup = false, nowMs = 1000)
        stats.record("com.a.app", popup = false, nowMs = 2000)
        stats.record("com.a.app", popup = true, nowMs = 3000)
        stats.record("com.b.app", popup = false, nowMs = 4000)
        val snapshot = stats.snapshot()
        assertEquals(3, snapshot.ads)
        assertEquals(1, snapshot.popups)
        assertEquals("most recent first", listOf("com.b.app", "com.a.app"), snapshot.apps.map { it.packageName })
        assertEquals(AppSkips("com.a.app", 2, 1, 3000), snapshot.apps[1])
        assertEquals(3, snapshot.apps[1].total)
    }

    @Test
    fun resetClearsEverything() {
        val store = MemoryStore()
        val stats = SkipAdStats(store)
        stats.record("com.a.app", popup = false, nowMs = 1000)
        stats.reset()
        assertEquals(SkipSnapshot(0, 0, emptyList()), stats.snapshot())
        assertNull(store.getString(SkipAdStats.APPS_KEY))
    }

    @Test
    fun onlyAPackageACountAndATimeAreStored() {
        val store = MemoryStore()
        SkipAdStats(store).record("com.a.app", popup = false, nowMs = 1234)
        val text = store.getString(SkipAdStats.APPS_KEY)!!
        assertEquals(setOf("com.a.app"), (Json.parse(text) as Map<*, *>).keys)
        val entry = (Json.parse(text) as Map<*, *>)["com.a.app"] as Map<*, *>
        assertEquals(setOf("n", "p", "t"), entry.keys)
    }

    @Test
    fun theListIsCapped() {
        val stats = SkipAdStats(MemoryStore())
        for (index in 0 until SkipAdStats.MAX_APPS + 20) stats.record("com.app$index", popup = false, nowMs = index.toLong() + 1)
        val apps = stats.snapshot().apps
        assertEquals(SkipAdStats.MAX_APPS, apps.size)
        assertTrue("the oldest were dropped", apps.none { it.packageName == "com.app0" })
    }

    @Test
    fun damagedDataIsReadAsNothing() {
        val store = MemoryStore()
        store.putString(SkipAdStats.APPS_KEY, "{not json")
        assertEquals(SkipSnapshot(0, 0, emptyList()), SkipAdStats(store).snapshot())
        store.putString(SkipAdStats.APPS_KEY, """{"com.a.app":{"n":-4,"p":"x","t":5},"x":3}""")
        assertEquals(listOf(AppSkips("com.a.app", 0, 0, 5)), SkipAdStats(store).snapshot().apps)
    }
}
