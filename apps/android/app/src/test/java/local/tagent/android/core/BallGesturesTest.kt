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
        assertEquals(GestureAction.PASS_TAP, d[GestureSlot.TAP])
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
            // All but the tool; passing the tap on only for the Tap slot.
            assertEquals(GestureAction.entries.size - (if (slot == GestureSlot.TAP) 1 else 2), choices.size)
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
        assertEquals(Unavailable.NEEDS_SHARED_CLIPBOARD, BallGestures.unavailable(GestureAction.RECENT_CLIPBOARD, 34, true))
        assertNull(BallGestures.unavailable(GestureAction.RECENT_CLIPBOARD, 26, false, clipboard = true))
        assertFalse(BallGestures.runs(GestureAction.RECENT_CLIPBOARD, locked = false, api = 34, canScreenshot = true))
        assertTrue(BallGestures.runs(GestureAction.RECENT_CLIPBOARD, locked = false, api = 34, canScreenshot = true, clipboard = true))
        assertFalse(BallGestures.runs(GestureAction.RECENT_CLIPBOARD, locked = true, api = 34, canScreenshot = true, clipboard = true))
        assertEquals(GestureAction.RECENT_CLIPBOARD, GestureAction.parse("recentClipboard"))
        for (action in GestureAction.entries.filter { it != GestureAction.LOCK_SCREEN && it != GestureAction.SCREENSHOT && it != GestureAction.RECENT_CLIPBOARD }) {
            assertNull("$action runs everywhere", BallGestures.unavailable(action, 26, false))
        }
    }

    @Test
    fun recognitionFollowsTheAssignment() {
        val d = BallGestures.recognition(GestureAssignment.DEFAULT)
        assertTrue("the tap passes on", d.tapsMatter && d.tapFires && d.tapPasses)
        assertFalse("no double tap: it passes at the lift", d.tapWaits)
        val noTap = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.TAP, GestureAction.NONE))
        assertFalse("no tap does anything: taps are not looked at", noTap.tapsMatter || noTap.tapPasses)
        assertTrue("the hold opens the tool: its timer runs", d.holdTool)
        assertTrue("Back and Home: a threshold", d.sideSplit)
        assertFalse("up and up long both open T-Agent: no threshold, no tick", d.upSplit)
        assertTrue(d.downSplit)
        val tapOnly = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.TAP, GestureAction.HOME))
        assertTrue(tapOnly.tapsMatter && tapOnly.tapFires)
        assertFalse("no double tap: the tap is not delayed", tapOnly.tapWaits)
        val double = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.TAP, GestureAction.NONE).with(GestureSlot.DOUBLE_TAP, GestureAction.LOCK_SCREEN))
        assertTrue(double.tapWaits)
        assertFalse("the single tap is None: told to nobody", double.tapFires)
        val shortNone = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.SIDE_SHORT, GestureAction.NONE))
        assertTrue("None short and Home long still differ: a threshold", shortNone.sideSplit)
        val same = BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.DOWN_LONG, GestureAction.RECENTS))
        assertFalse(same.downSplit)
        assertFalse(BallGestures.recognition(GestureAssignment.DEFAULT.with(GestureSlot.HOLD, GestureAction.NONE)).holdTool)
    }

    @Test
    fun passingTheTapOnIsTheTapSlotsDefaultAndNoOtherSlotsChoice() {
        assertEquals("passTap", GestureAction.PASS_TAP.key)
        for (slot in GestureSlot.entries) assertEquals(slot == GestureSlot.TAP, BallGestures.allowed(slot, GestureAction.PASS_TAP))
        // A missing word is the default; another choice and None stay as stored; an unknown word is the default.
        fun tap(word: String?) = BallGestures.read { if (it == BallGestures.storeKey(GestureSlot.TAP)) word else null }[GestureSlot.TAP]
        assertEquals(GestureAction.PASS_TAP, tap(null))
        assertEquals(GestureAction.PASS_TAP, tap("teleport"))
        assertEquals(GestureAction.NONE, tap("none"))
        assertEquals(GestureAction.HOME, tap("home"))
        // Stored for another slot it is that slot's default.
        assertEquals(GestureAction.NONE, BallGestures.read { if (it == BallGestures.storeKey(GestureSlot.DOUBLE_TAP)) "passTap" else null }[GestureSlot.DOUBLE_TAP])
        assertFalse("it needs the point of the tap, not the gate of the other actions", BallGestures.runs(GestureAction.PASS_TAP, locked = false, api = 34, canScreenshot = true))
    }

    @Test
    fun aTapIsPassedOnOnlyWithNothingElseGoingOn() {
        fun allowed(locked: Boolean = false, finger: Boolean = false, fan: Boolean = false, ball: Boolean = false, placing: Boolean = false, passing: Boolean = false) =
            TapPass.allowed(locked, finger, fan, ball, placing, passing)
        assertTrue(allowed())
        assertFalse(allowed(locked = true))
        assertFalse(allowed(finger = true))
        assertFalse(allowed(fan = true))
        assertFalse(allowed(ball = true))
        assertFalse(allowed(placing = true))
        assertFalse(allowed(passing = true))
        assertTrue("the line never stays untouchable for long", TapPass.SAFETY_MS in (TapPass.SETTLE_MS + TapPass.TAP_MS + 1)..3000)
    }

    @Test
    fun theServiceIsToBeTurnedOffAndOnWhenPassingIsSetAndCannotWork() {
        val pass = GestureAction.PASS_TAP
        assertTrue(TapPass.needsRestart(serviceOn = true, tap = pass, granted = false, failing = false))
        assertTrue(TapPass.needsRestart(serviceOn = true, tap = pass, granted = true, failing = true))
        assertFalse(TapPass.needsRestart(serviceOn = true, tap = pass, granted = true, failing = false))
        assertFalse(TapPass.needsRestart(serviceOn = false, tap = pass, granted = false, failing = true))
        assertFalse(TapPass.needsRestart(serviceOn = true, tap = GestureAction.NONE, granted = false, failing = true))
    }

    @Test
    fun onlyARefusedRequestOrThreeCancelsInARowSayThatPassingFails() {
        val o = TapOutcomes()
        assertFalse(o.failing)
        o.cancelled()
        assertFalse("one cancelled pass is ordinary", o.failing)
        o.cancelled()
        assertFalse(o.failing)
        o.completed()
        o.cancelled()
        o.cancelled()
        assertFalse("a completed pass starts the count again", o.failing)
        o.cancelled()
        assertTrue(o.failing)
        o.completed()
        assertFalse(o.failing)
        o.notSent()
        assertTrue("the system did not take the request", o.failing)
        o.completed()
        assertFalse(o.failing)
        assertEquals(3, TapPass.CANCELS_IN_A_ROW)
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

    @Test
    fun theMediaKeysAndOpenTMusicAreChoicesButNoDefault() {
        assertEquals(listOf(GestureAction.MEDIA_PLAY_PAUSE, GestureAction.MEDIA_NEXT, GestureAction.MEDIA_PREVIOUS), BallGestures.MEDIA)
        for (action in BallGestures.MEDIA + GestureAction.OPEN_MUSIC) {
            assertEquals(action, GestureAction.parse(action.key))
            assertTrue("$action is offered for a swipe", BallGestures.allowed(GestureSlot.UP_SHORT, action))
            assertTrue("$action is offered for a tap", BallGestures.allowed(GestureSlot.TAP, action))
            assertFalse("the hold takes only the tool", BallGestures.allowed(GestureSlot.HOLD, action))
            assertNull("$action runs on every Android version", BallGestures.unavailable(action, 26, false))
            assertTrue(BallGestures.runs(action, locked = false, api = 26, canScreenshot = false))
            assertFalse("nothing on the lock screen", BallGestures.runs(action, locked = true, api = 34, canScreenshot = true))
            assertFalse("no default uses $action", action in BallGestures.DEFAULTS.values)
        }
        assertEquals("mediaPlayPause", GestureAction.MEDIA_PLAY_PAUSE.key)
        assertEquals("openMusic", GestureAction.OPEN_MUSIC.key)
        val stored = mutableMapOf(BallGestures.storeKey(GestureSlot.DOUBLE_TAP) to "mediaPlayPause", BallGestures.storeKey(GestureSlot.HOLD) to "mediaNext")
        val read = BallGestures.read { stored[it] }
        assertEquals(GestureAction.MEDIA_PLAY_PAUSE, read[GestureSlot.DOUBLE_TAP])
        assertEquals("a media key stored for the hold takes the hold's default", GestureAction.SELECT, read[GestureSlot.HOLD])
    }
}
