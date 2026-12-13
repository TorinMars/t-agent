package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LineSettingsTest {
    private fun settings(vararg pairs: Pair<String, String>): Pair<LineSettings, MemoryStore> {
        val store = MemoryStore()
        for ((k, v) in pairs) store.putString(k, v)
        return LineSettings(store) to store
    }

    // ---- The home and its migration ----

    @Test
    fun aFreshInstallIsTheLeftEdgeAt62PercentWithNoNotice() {
        val (s, store) = settings()
        assertEquals(LineHome(LineEdge.LEFT, 0.62f), s.home)
        assertFalse(s.migrationNoticeDue)
        assertEquals("reading stores nothing for a fresh install", 0, store.size())
    }

    @Test
    fun aFreeBallBecomesTheLineAtItsEdgeAndHeightAndTheNoticeIsDueOnce() {
        val (s, store) = settings(FloatBallSettings.KEY_HOME to "0.3,0.45")
        assertFalse(s.migrationNoticeDue)
        assertEquals(LineHome(LineEdge.LEFT, 0.45f), s.home)
        assertTrue("the first read flags the one-time notice", s.migrationNoticeDue)
        assertEquals("the home is rewritten as the edge", "0.0,0.45", store.getString(FloatBallSettings.KEY_HOME))
        assertTrue(store.getBoolean(LineSettings.KEY_MIGRATED, false))
        assertEquals("tagent.floatball.lineMigrated", LineSettings.KEY_MIGRATED)
        // Read again: the same home, the same single flag.
        assertEquals(LineHome(LineEdge.LEFT, 0.45f), s.home)
        s.clearMigrationNotice()
        assertFalse(s.migrationNoticeDue)
        assertNull(store.getString(LineSettings.KEY_MIGRATED))
        // Once cleared it is never flagged again: the stored home is an edge now.
        assertEquals(LineHome(LineEdge.LEFT, 0.45f), s.home)
        assertFalse(s.migrationNoticeDue)
    }

    @Test
    fun theMigrationTableThroughTheSettings() {
        val table = listOf(
            Triple("0.0,0.6", LineHome(LineEdge.LEFT, 0.6f), false),
            Triple("0.49,0.6", LineHome(LineEdge.LEFT, 0.6f), true),
            Triple("0.5,0.6", LineHome(LineEdge.RIGHT, 0.6f), true),
            Triple("1.0,0.6", LineHome(LineEdge.RIGHT, 0.6f), false),
            Triple("garbage", LineHome.DEFAULT, false),
        )
        for ((text, home, due) in table) {
            val (s, _) = settings(FloatBallSettings.KEY_HOME to text)
            assertEquals(text, home, s.home)
            assertEquals("$text notice", due, s.migrationNoticeDue)
        }
    }

    @Test
    fun aHomeThatWasAlreadyAnEdgeNeedsNoNoticeAndASetHomeIsStoredAsAnEdge() {
        val (s, store) = settings(FloatBallSettings.KEY_HOME to "1.0,0.8")
        assertEquals(LineHome(LineEdge.RIGHT, 0.8f), s.home)
        assertFalse(s.migrationNoticeDue)
        s.home = LineHome(LineEdge.LEFT, 0.25f)
        assertEquals("0.0,0.25", store.getString(FloatBallSettings.KEY_HOME))
        assertEquals(LineHome(LineEdge.LEFT, 0.25f), s.home)
        assertFalse(s.migrationNoticeDue)
        // The ball's own settings read the same text.
        assertEquals(BallHome(0f, 0.25f), FloatBallSettings(store).home)
    }

    // ---- The inset ----

    @Test
    fun theInsetIsZeroTo24InStepsOfTwoAndTheDefaultIsNoKey() {
        val (s, store) = settings()
        assertEquals(0, s.inset)
        assertEquals("tagent.floatball.lineInset", LineSize.INSET.key)
        s.inset = 12
        assertEquals(12, s.inset)
        assertEquals("12", store.getString(LineSize.INSET.key))
        s.inset = 0
        assertNull("the default is stored as no key", store.getString(LineSize.INSET.key))
        // The clamp, both when it is set and when a stored one is read.
        s.inset = 100
        assertEquals(24, s.inset)
        s.inset = -5
        assertEquals(0, s.inset)
        s.inset = 7
        assertEquals("on the step: 7 is 8", 8, s.inset)
        for (stored in listOf("99" to 24, "-3" to 0, "13" to 14, " 6 " to 6, "abc" to 0, "" to 0, "2.5" to 0)) {
            store.putString(LineSize.INSET.key, stored.first)
            assertEquals("stored '${stored.first}'", stored.second, s.inset)
        }
        assertEquals(0, LineSize.INSET.min)
        assertEquals(24, LineSize.INSET.max)
        assertEquals(2, LineSize.INSET.step)
    }

    // ---- The long-pull distances and their migration ----

    @Test
    fun theThreeDistancesDefaultTo72WithTheirOwnKeys() {
        val (s, _) = settings()
        assertEquals(PullDistances(72, 72, 72), s.pullDistances)
        assertEquals(PullDistances.DEFAULT, s.pullDistances)
        assertEquals("tagent.floatball.longSide", LineSize.LONG_SIDE.key)
        assertEquals("the existing keys", BallSize.LONG_UP.key, LineSize.LONG_UP.key)
        assertEquals(BallSize.LONG_DOWN.key, LineSize.LONG_DOWN.key)
        assertEquals(LongDistances(72, 72, 72, 72), s.pullDistances.toLong())
        assertEquals(72, s.pullDistances.of(Region.LEFT))
    }

    @Test
    fun upAndDownKeepTheirStoredValuesAndAreClamped() {
        val (s, store) = settings(BallSize.LONG_UP.key to "96", BallSize.LONG_DOWN.key to "500")
        assertEquals(PullDistances(72, 96, 160), s.pullDistances)
        s.setSize(LineSize.LONG_UP, 20)
        s.setSize(LineSize.LONG_DOWN, 100)
        assertEquals("32", store.getString(BallSize.LONG_UP.key))
        assertEquals("on the step of 8 from 32: 100 is 104", "104", store.getString(BallSize.LONG_DOWN.key))
        assertEquals(PullDistances(72, 32, 104), s.pullDistances)
        assertEquals(104, s.pullDistances.of(Region.DOWN))
        assertEquals(32, s.pullDistances.of(Region.UP))
        // The ball's own reading of the same keys agrees.
        assertEquals(32, FloatBallSettings(store).size(BallSize.LONG_UP))
    }

    @Test
    fun sidewaysIsTheLargerOfTheTwoOldKeysAndTheOldKeysGo() {
        val (s, store) = settings(BallSize.LONG_LEFT.key to "40", BallSize.LONG_RIGHT.key to "104")
        assertEquals(104, s.size(LineSize.LONG_SIDE))
        assertEquals("104", store.getString(LineSize.LONG_SIDE.key))
        assertNull(store.getString(BallSize.LONG_LEFT.key))
        assertNull(store.getString(BallSize.LONG_RIGHT.key))
        // Read again: the same, and the new key is the truth.
        assertEquals(PullDistances(104, 72, 72), s.pullDistances)
        s.setSize(LineSize.LONG_SIDE, 48)
        assertEquals(48, s.size(LineSize.LONG_SIDE))
    }

    @Test
    fun anOldKeyThatIsNotStoredCountsAsItsDefaultAndAGarbageOneToo() {
        // Only the left stored, below the default: the larger is the unstored right's default.
        val (a, aStore) = settings(BallSize.LONG_LEFT.key to "40")
        assertEquals(72, a.size(LineSize.LONG_SIDE))
        assertNull("the default is no key", aStore.getString(LineSize.LONG_SIDE.key))
        assertNull(aStore.getString(BallSize.LONG_LEFT.key))
        // Only the right stored, above it.
        val (b, _) = settings(BallSize.LONG_RIGHT.key to "128")
        assertEquals(128, b.size(LineSize.LONG_SIDE))
        // Out of range and garbage.
        val (c, _) = settings(BallSize.LONG_LEFT.key to "9999", BallSize.LONG_RIGHT.key to "x")
        assertEquals(160, c.size(LineSize.LONG_SIDE))
        val (e, _) = settings(BallSize.LONG_LEFT.key to "nonsense", BallSize.LONG_RIGHT.key to "")
        assertEquals(72, e.size(LineSize.LONG_SIDE))
    }

    @Test
    fun aStoredNewValueWinsOverOldKeys() {
        val (s, store) = settings(LineSize.LONG_SIDE.key to "56", BallSize.LONG_LEFT.key to "150", BallSize.LONG_RIGHT.key to "150")
        assertEquals(56, s.size(LineSize.LONG_SIDE))
        assertEquals("the old keys are left alone", "150", store.getString(BallSize.LONG_LEFT.key))
    }

    @Test
    fun resetPutsEveryValueBackAndTheOldSidewaysKeysCannotComeBack() {
        val (s, store) = settings(
            LineSize.INSET.key to "10", LineSize.LONG_SIDE.key to "96", BallSize.LONG_UP.key to "40", BallSize.LONG_DOWN.key to "40",
            BallSize.LONG_LEFT.key to "150",
        )
        s.resetSizes()
        assertEquals(0, s.inset)
        assertEquals(PullDistances.DEFAULT, s.pullDistances)
        assertNull(store.getString(BallSize.LONG_LEFT.key))
    }

    @Test
    fun everyKeyIsInTheBallsOwnNamespace() {
        val keys = LineSize.entries.map { it.key } + LineSettings.KEY_MIGRATED
        assertTrue(keys.all { it.startsWith("tagent.floatball.") })
        assertEquals(keys.size, keys.toSet().size)
        assertTrue("no clash with the ball's other keys", keys.none { it in setOf(FloatBallSettings.KEY_HOME, FloatBallSettings.KEY_SHOW, FloatBallSettings.KEY_FAN) })
    }
}
