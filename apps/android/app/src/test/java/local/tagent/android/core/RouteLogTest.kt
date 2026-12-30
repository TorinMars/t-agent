package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteLogTest {
    private fun entry(t: Long, host: String = "a.test", app: String = "local.app", ok: Boolean = true, route: String = "proxy", n: Int = 1) =
        RouteLog.Entry(t, t, app, host, 443, "tcp", "Match", route, "PROXY", "HK", ok, if (ok) "" else "timeout", n)

    @Test
    fun coreAnswerBecomesEntriesWithThePackage() {
        val answer = Json.parse("""{"ok":true,"entries":[{"t":1000,"last":2000,"uid":10001,"host":"a.test","port":443,"net":"tcp","rule":"Match","route":"direct","node":"DIRECT","ok":true,"n":2},{"uid":-1,"host":"x"}]}""") as Map<*, *>
        val got = RouteLog.fromCore(answer) { "pkg$it" }
        assertEquals(1, got.size)
        assertEquals("pkg10001", got[0].app)
        assertEquals(2, got[0].n)
        assertEquals("DIRECT", RouteLog.routeText(got[0]))
        assertEquals(got, RouteLog.read(RouteLog.line(got[0])))
    }

    @Test
    fun repeatsWithinAMinuteAreOneEntry() {
        val kept = RouteLog.merged(listOf(entry(0)), listOf(entry(30_000), entry(200_000), entry(200_000, ok = false)))
        assertEquals(3, kept.size)
        assertEquals(2, kept[0].n)
        assertEquals(30_000L, kept[0].last)
    }

    @Test
    fun oldAndTooManyAreDropped() {
        val now = RouteLog.KEEP_MS * 2
        assertEquals(1, RouteLog.trimmed(listOf(entry(0), entry(now)), now).size)
        assertEquals(RouteLog.MAX_ENTRIES, RouteLog.trimmed((0..RouteLog.MAX_ENTRIES + 5).map { entry(now + it) }, now).size)
    }

    @Test
    fun filtersSearchAndOrder() {
        val list = listOf(entry(1, "asr.example.com"), entry(2, "b.test", ok = false, route = "direct"), entry(3, "c.test", app = "other.app"))
        assertEquals(listOf("c.test", "b.test", "asr.example.com"), RouteLog.filtered(list, RouteLog.Filter.ALL, "").map { it.host })
        assertEquals(listOf("b.test"), RouteLog.filtered(list, RouteLog.Filter.FAILED, "").map { it.host })
        assertEquals(listOf("b.test"), RouteLog.filtered(list, RouteLog.Filter.DIRECT, "").map { it.host })
        assertEquals(2, RouteLog.filtered(list, RouteLog.Filter.PROXIED, "").size)
        assertEquals(listOf("asr.example.com"), RouteLog.filtered(list, RouteLog.Filter.ALL, "EXAMPLE").map { it.host })
        assertEquals(listOf("c.test"), RouteLog.filtered(list, RouteLog.Filter.ALL, "My Other") { if (it == "other.app") "My Other App" else it }.map { it.host })
        assertTrue(RouteLog.uploadBody(list).contains("\"routes\""))
        assertTrue(RouteLog.copyText(list.take(1)) { "t" }.contains("local.app  asr.example.com:443/tcp  Match -> PROXY[HK]  ok"))
    }
}
