package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneConfigTest {
    private val store = MemoryStore()
    private val settings = FloatBallSettings(store)
    private val line = LineSettings(store)

    private fun apply(id: String, value: Any?) = PhoneConfig.applyBall(id, value, settings, line)
    private fun read(id: String) = PhoneConfig.readBall(id, settings, line)

    @Test
    fun theIdsAreUniqueAndEveryBallSettingCanBeRead() {
        assertEquals(PhoneConfig.IDS.size, PhoneConfig.IDS.toSet().size)
        for (id in PhoneConfig.IDS.filter { it.startsWith("ball.") && it != "ball.accessibility" }) assertTrue(id, read(id) != null)
    }

    @Test
    fun gesturesAreSetTheWayAppSettingsDoes() {
        assertTrue(apply("ball.gesture.sideShort", "screenshot"))
        assertEquals(GestureAction.SCREENSHOT, settings.gestures[GestureSlot.SIDE_SHORT])
        assertEquals("screenshot", read("ball.gesture.sideShort"))
        // The hold takes only None or the tool; passing the tap on is the Tap slot's alone; an unknown word is refused.
        assertFalse(apply("ball.gesture.hold", "back"))
        assertFalse(apply("ball.gesture.sideShort", "passTap"))
        assertFalse(apply("ball.gesture.sideShort", "fly"))
        assertFalse(apply("ball.gesture.sideShort", true))
    }

    @Test
    fun theSizesPartsAndPlaceOfTheLine() {
        assertTrue(apply("ball.pull-side", 80L))
        assertEquals(80, line.size(LineSize.LONG_SIDE))
        assertTrue(apply("ball.line-inset", 6.0))
        assertEquals(6, read("ball.line-inset"))
        assertFalse(apply("ball.line-inset", 6.5))
        assertTrue(apply("ball.touch-width", 24))
        assertEquals(24, settings.size(BallSize.LINE_WIDTH))
        assertTrue(apply("ball.status-parts", listOf("vpn")))
        assertEquals(listOf("vpn"), read("ball.status-parts"))
        assertFalse(apply("ball.status-parts", listOf("music")))
        assertTrue(apply("ball.edge", "right"))
        assertTrue(apply("ball.position", 30))
        assertEquals("right", read("ball.edge"))
        assertEquals(30, read("ball.position"))
        assertFalse(apply("ball.position", 101))
        assertFalse(apply("ball.unknown", 1))
    }

    @Test
    fun changesThatAreTooOldOrDamagedAreLeftOut() {
        val body = """{"changes":[{"id":"a","setting":"vpn.on","value":true,"expires_at":2000},{"id":"b","setting":"vpn.on","value":false,"expires_at":900},
            {"setting":"x","expires_at":2000},{"id":"c","setting":"ball.position","value":40,"expires_at":1500}]}"""
        val changes = PhoneConfig.parseChanges(body, now = 1000)
        assertEquals(listOf("a", "c"), changes.map { it.id })
        assertEquals(true, changes[0].value)
        assertEquals(40, PhoneConfig.whole(changes[1].value))
        assertEquals(emptyList<PhoneChange>(), PhoneConfig.parseChanges("nonsense", 0))
    }

    @Test
    fun theReportAndTheResultsAsTheEngineReadsThem() {
        val values = listOf(PhoneValue("vpn.on", false, "vpn-consent"), PhoneValue("ball.status-parts", listOf("vpn")))
        val report = Json.parse(PhoneConfig.snapshotBody("p1", "Phone", "2.0.0", false, values)) as Map<*, *>
        assertEquals(false, report["allow_changes"])
        val settings = report["settings"] as List<*>
        assertEquals("vpn-consent", (settings[0] as Map<*, *>)["needs"])
        assertNull((settings[1] as Map<*, *>)["needs"])
        val results = Json.parse(PhoneConfig.resultsBody("p1", "Phone", "2.0.0", true, values, listOf(PhoneResult("c1", false, needs = "vpn-consent")))) as Map<*, *>
        assertEquals("vpn-consent", ((results["results"] as List<*>)[0] as Map<*, *>)["needs"])
        assertTrue(results["snapshot"] is Map<*, *>)
        assertEquals("http://h:1/api/android-app/config/snapshot", PhoneConfig.url("http://h:1/", "snapshot"))
    }
}
