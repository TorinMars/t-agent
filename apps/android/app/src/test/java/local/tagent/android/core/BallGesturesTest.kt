package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BallGesturesTest {
    @Test
    fun theDefaultsAreTheUsersTable() {
        val d = GestureAssignment.DEFAULT
        assertEquals(GestureAction.NONE, d[GestureSlot.TAP])
        assertEquals(GestureAction.NONE, d[GestureSlot.DOUBLE_TAP])
        assertEquals(GestureAction.BACK, d[GestureSlot.SIDE_SHORT])
        assertEquals(GestureAction.HOME, d[GestureSlot.SIDE_LONG])
        assertEquals(GestureAction.SELECT, d[GestureSlot.HOLD])
        assertEquals(GestureAction.OPEN_APP, d[GestureSlot.UP_SHORT])
        assertEquals(GestureAction.OPEN_APP, d[GestureSlot.UP_LONG])
        assertEquals(GestureAction.RECENTS, d[GestureSlot.DOWN_SHORT])
        assertEquals(GestureAction.NOTIFICATIONS, d[GestureSlot.DOWN_LONG])
        assertEquals("every slot has a default", GestureSlot.entries.toSet(), BallGestures.DEFAULTS.keys)
    }

    @Test
    fun theHoldTakesOnlyNoneOrTheToolAndTheOthersNeverTheTool() {
        assertEquals(listOf(GestureAction.NONE, GestureAction.SELECT), BallGestures.choices(GestureSlot.HOLD))
        for (slot in GestureSlot.entries.filter { it != GestureSlot.HOLD }) {
            val choices = BallGestures.choices(slot)
            assertFalse("$slot cannot take the tool", GestureAction.SELECT in choices)
            assertEquals(GestureAction.entries.size - 1, choices.size)
            assertEquals(GestureAction.NONE, choices.first())
        }
        // A not allowed pair is the slot's default.
        assertEquals(GestureAction.SELECT, GestureAssignment(mapOf(GestureSlot.HOLD to GestureAction.HOME))[GestureSlot.HOLD])
        assertEquals(GestureAction.BACK, GestureAssignment(mapOf(GestureSlot.SIDE_SHORT to GestureAction.SELECT))[GestureSlot.SIDE_SHORT])
    }

    @Test
    fun storedWordsAreReadSafely() {
        val stored = mapOf(
            "tagent.floatball.gesture.tap" to "lockScreen",
            "tagent.floatball.gesture.doubleTap" to "teleport", // a newer app's action: the default
            "tagent.floatball.gesture.sideShort" to "", // empty: the default
            "tagent.floatball.gesture.hold" to "none",
            "tagent.floatball.gesture.downLong" to "quickSettings",
        )
        val a = BallGestures.read { stored[it] }
        assertEquals(GestureAction.LOCK_SCREEN, a[GestureSlot.TAP])
        assertEquals(GestureAction.NONE, a[GestureSlot.DOUBLE_TAP])
        assertEquals(GestureAction.BACK, a[GestureSlot.SIDE_SHORT])
        assertEquals(GestureAction.NONE, a[GestureSlot.HOLD])
        assertEquals(GestureAction.QUICK_SETTINGS, a[GestureSlot.DOWN_LONG])
        assertEquals(GestureAction.HOME, a[GestureSlot.SIDE_LONG])
        assertEquals(GestureAssignment.DEFAULT, BallGestures.read { null })
        // Every action's word reads back as itself.
        for (action in GestureAction.entries) assertEquals(action, GestureAction.parse(action.key))
        assertNull(GestureAction.parse("HOME"))
        assertEquals("tagent.floatball.gesture.upLong", BallGestures.storeKey(GestureSlot.UP_LONG))
        assertEquals(GestureSlot.entries.size, GestureSlot.entries.map { it.key }.toSet().size)
    }

    @Test
    fun availabilityFollowsTheApiLevelAndTheCapability() {
        assertEquals(Unavailable.NEEDS_ANDROID_9, BallGestures.unavailable(GestureAction.LOCK_SCREEN, 27, true))
        assertNull(BallGestures.unavailable(GestureAction.LOCK_SCREEN, 28, false))
        assertEquals(Unavailable.NEEDS_ANDROID_11, BallGestures.unavailable(GestureAction.SCREENSHOT, 29, true))
        assertEquals(Unavailable.NEEDS_SCREENSHOT_CAPABILITY, BallGestures.unavailable(GestureAction.SCREENSHOT, 34, false))
        assertNull(BallGestures.unavailable(GestureAction.SCREENSHOT, 30, true))
        for (action in GestureAction.entries.filter { it != GestureAction.LOCK_SCREEN && it != GestureAction.SCREENSHOT }) {
            assertNull("$action runs everywhere", BallGestures.unavailable(action, 26, false))
        }
    }

    @Test
    fun recognitionFollowsTheAssignment() {
        val d = BallGestures.recognition(GestureAssignment.DEFAULT)
        assertFalse("no tap does anything: taps are not looked at", d.tapsMatter)
        assertFalse(d.tapWaits)
        assertTrue("the hold opens the tool: its timer runs", d.holdTool)
        assertTrue("Back and Home: a threshold", d.sideSplit)
        assertFalse("up and up long both open T-Agent: no threshold, no tick", d.upSplit)
        assertTrue(d.downSplit)
        val tapOnly = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.TAP, GestureAction.HOME))
        assertTrue(tapOnly.tapsMatter && tapOnly.tapFires)
        assertFalse("no double tap: the tap is not delayed", tapOnly.tapWaits)
        val double = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN))
        assertTrue(double.tapWaits)
        assertFalse("the single tap is None: told to nobody", double.tapFires)
        val shortNone = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.SIDE_SHORT, GestureAction.NONE))
        assertTrue("None short and Home long still differ: a threshold", shortNone.sideSplit)
        val same = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.DOWN_LONG, GestureAction.RECENTS))
        assertFalse(same.downSplit)
        assertFalse(BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.HOLD, GestureAction.NONE)).holdTool)
    }

    @Test
    fun theGlobalActionsAreTheSystemOnes() {
        assertEquals(
            setOf(GestureAction.BACK, GestureAction.HOME, GestureAction.RECENTS, GestureAction.NOTIFICATIONS, GestureAction.QUICK_SETTINGS, GestureAction.LOCK_SCREEN),
            BallGestures.GLOBAL.toSet(),
        )
        assertEquals(GestureSlot.SIDE_LONG, GestureSlot.SIDE_SHORT.pair)
        assertEquals(GestureSlot.DOWN_SHORT, GestureSlot.DOWN_LONG.pair)
        assertNull(GestureSlot.HOLD.pair)
        assertNull(GestureSlot.TAP.pair)
    }

    @Test
    fun openTAgentTogglesAndNothingRunsOnTheLockScreen() {
        assertEquals(AppToggle.OPEN, AppToggle.of(inFront = false, locked = false))
        assertEquals(AppToggle.BACK, AppToggle.of(inFront = true, locked = false))
        assertEquals(AppToggle.NOTHING, AppToggle.of(inFront = false, locked = true))
        assertEquals(AppToggle.NOTHING, AppToggle.of(inFront = true, locked = true))
        for (action in GestureAction.entries) {
            assertFalse("$action does nothing on the lock screen", BallGestures.runs(action, locked = true, api = 34, canScreenshot = true))
        }
        assertFalse(BallGestures.runs(GestureAction.NONE, locked = false, api = 34, canScreenshot = true))
        assertFalse("the tool comes only from the hold", BallGestures.runs(GestureAction.SELECT, locked = false, api = 34, canScreenshot = true))
        assertFalse("a slot holding an action this phone cannot do does nothing", BallGestures.runs(GestureAction.LOCK_SCREEN, locked = false, api = 27, canScreenshot = true))
        assertTrue(BallGestures.runs(GestureAction.BACK, locked = false, api = 26, canScreenshot = false))
    }
}
