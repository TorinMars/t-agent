package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockPolicyTest {
    private val now = 1_000_000_000L

    @Test
    fun theLockIsFiveMinutes() = assertEquals(300_000L, LockPolicy.LOCK_AFTER_BACKGROUND_MS)

    @Test
    fun locksAtLaunchOnlyWhenOn() {
        assertTrue(LockPolicy.locksAtLaunch(true))
        assertFalse(LockPolicy.locksAtLaunch(false))
    }

    @Test
    fun neverLocksOnReturnWhenOff() {
        assertFalse(LockPolicy.locksOnReturn(false, null, now))
        assertFalse(LockPolicy.locksOnReturn(false, now - 10 * 60_000, now))
    }

    @Test
    fun locksAfterFiveMinutes() {
        assertFalse(LockPolicy.locksOnReturn(true, now - 1_000, now))
        assertFalse(LockPolicy.locksOnReturn(true, now - 299_999, now))
        assertTrue(LockPolicy.locksOnReturn(true, now - 300_000, now))
        assertTrue(LockPolicy.locksOnReturn(true, now - 3_600_000, now))
    }

    @Test
    fun aMissingTimeOrAClockThatWentBackLocks() {
        assertTrue(LockPolicy.locksOnReturn(true, null, now))
        assertTrue(LockPolicy.locksOnReturn(true, now + 1, now))
    }
}
