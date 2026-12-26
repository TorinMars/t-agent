package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfilePickupTest {
    private val hour = 3_600_000L
    private val now = 100 * hour

    @Test
    fun aWakeUpFetchesOnlyWhenTheCopyIsOldOrAQuietChangeIsOld() {
        // a young copy and nothing quiet: nothing
        assertFalse(ProfilePickup.wakeDue(true, now - hour, null, null, now))
        assertFalse(ProfilePickup.wakeDue(true, now - 5 * hour, 3600L, null, now))
        // the copy is six hours old (or there is none, or the clock went back)
        assertTrue(ProfilePickup.wakeDue(true, now - 6 * hour, null, null, now))
        assertTrue(ProfilePickup.wakeDue(true, null, null, null, now))
        assertTrue(ProfilePickup.wakeDue(true, now + hour, null, null, now))
        // the engine says a quiet change waits for more than six hours
        assertTrue(ProfilePickup.wakeDue(true, now - hour, 6 * 3600L, null, now))
        assertTrue(ProfilePickup.wakeDue(true, now - hour, 7 * 3600L, null, now))
        // never with the VPN off (the start fetches)
        assertFalse(ProfilePickup.wakeDue(false, null, 99999L, null, now))
    }

    @Test
    fun aTryIsNotRepeatedAtEveryWakeUp() {
        assertFalse(ProfilePickup.wakeDue(true, null, null, now - 5 * 60_000L, now))
        assertTrue(ProfilePickup.wakeDue(true, null, null, now - 10 * 60_000L, now))
    }

    @Test
    fun aDialFailureFetchesBeforeActingButNotOftener() {
        assertTrue(ProfilePickup.dialDue(null, now))
        assertFalse(ProfilePickup.dialDue(now - 60_000L, now))
        assertTrue(ProfilePickup.dialDue(now - 5 * 60_000L, now))
        assertTrue(ProfilePickup.dialDue(now + 1000L, now))
    }

    @Test
    fun aStartSkipsTheFetchWhenTheEngineCannotBeReachedUnlessThereIsNoCopy() {
        assertTrue(ProfilePickup.startFetchDue(engineCantReach = false, haveCopy = true))
        assertFalse(ProfilePickup.startFetchDue(engineCantReach = true, haveCopy = true))
        assertTrue("with no copy at all there is nothing to start from", ProfilePickup.startFetchDue(engineCantReach = true, haveCopy = false))
        assertTrue(ProfilePickup.startFetchDue(engineCantReach = false, haveCopy = false))
    }

    @Test
    fun theQuietAgeGrowsFromTheMomentThePollSaidIt() {
        assertNull(ProfilePickup.quietNow(null, now, now))
        assertEquals(120L, ProfilePickup.quietNow(100L, now - 20_000L, now))
        assertEquals(100L, ProfilePickup.quietNow(100L, now + 5000L, now))
    }

    @Test
    fun theLogSaysWhatWasDone() {
        assertEquals("none", ProfilePickup.applied(ProfilePickup.Why.START, true, true))
        assertEquals("none", ProfilePickup.applied(ProfilePickup.Why.AGE, false, true))
        assertEquals("none", ProfilePickup.applied(ProfilePickup.Why.AGE, true, false))
        assertEquals("reload", ProfilePickup.applied(ProfilePickup.Why.AGE, true, true))
        assertEquals("reload", ProfilePickup.applied(ProfilePickup.Why.DIAL_FAILURE, true, true))
        assertEquals(listOf("start", "dial-failure", "age", "event", "update"), ProfilePickup.Why.values().map { it.word })
    }

    @Test
    fun aRefusedProfileIsAlwaysLoggedAndAnUnchangedEventOrUpdateIsNot() {
        val updated = VpnEngine.ProfileResult.Updated("proxies: []", null)
        val refused = VpnEngine.ProfileResult.Failed(VpnEngine.Failure.UNREADABLE)
        for (why in ProfilePickup.Why.values()) {
            assertEquals(ProfilePickup.Logged(true, "refused"), ProfilePickup.logged(why, refused, true))
            assertNull(ProfilePickup.logged(why, VpnEngine.ProfileResult.Failed(VpnEngine.Failure.UNREACHABLE), true))
        }
        assertEquals(ProfilePickup.Logged(true, "reload"), ProfilePickup.logged(ProfilePickup.Why.EVENT, updated, true))
        assertEquals(ProfilePickup.Logged(true, "none"), ProfilePickup.logged(ProfilePickup.Why.UPDATE, updated, false))
        assertNull(ProfilePickup.logged(ProfilePickup.Why.EVENT, VpnEngine.ProfileResult.NotModified, true))
        assertNull(ProfilePickup.logged(ProfilePickup.Why.UPDATE, VpnEngine.ProfileResult.NotModified, true))
        assertEquals(ProfilePickup.Logged(false, "none"), ProfilePickup.logged(ProfilePickup.Why.AGE, VpnEngine.ProfileResult.NotModified, true))
    }
}
