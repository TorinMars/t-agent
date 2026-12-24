package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

class CoreProtectTest {
    @Test
    fun onlyTheCoreIsAnswered() {
        assertTrue(CoreProtect.accepts(peerUid = 10123, ownUid = 10123, peerPid = 4242, corePid = 4242))
        assertFalse("another app", CoreProtect.accepts(peerUid = 10200, ownUid = 10123, peerPid = 4242, corePid = 4242))
        assertFalse("another process of the app", CoreProtect.accepts(peerUid = 10123, ownUid = 10123, peerPid = 4243, corePid = 4242))
        assertFalse("no core yet", CoreProtect.accepts(peerUid = 10123, ownUid = 10123, peerPid = 4242, corePid = 0))
    }

    @Test
    fun theAnswerIsOkOnlyForOneProtectedDescriptor() {
        assertEquals(CoreProtect.OK, CoreProtect.answer(1, 1))
        assertEquals(CoreProtect.FAILED, CoreProtect.answer(1, 0))
        assertEquals(CoreProtect.FAILED, CoreProtect.answer(0, 0))
        assertEquals(CoreProtect.FAILED, CoreProtect.answer(2, 1))
        // The core reads 0 as protected and anything else as a failure (apps/android/core/protect).
        assertEquals(0, CoreProtect.OK)
    }

    @Test
    fun refusalsSayWhy() {
        assertEquals(null, CoreProtect.refusal(10123, 10123, 4242, 4242))
        assertEquals("a request from another app (uid 10200) refused", CoreProtect.refusal(10200, 10123, 4242, 4242))
        assertEquals("a request from pid 4242 refused: the core's pid is not known yet", CoreProtect.refusal(10123, 10123, 4242, 0))
        assertEquals("a request from pid 4243 refused: the core is pid 4242", CoreProtect.refusal(10123, 10123, 4243, 4242))
    }

    @Test
    fun failuresAreLoggedFirstOneByOneThenSparingly() {
        assertTrue(CoreProtect.logged(1))
        assertTrue(CoreProtect.logged(CoreProtect.LOG_FIRST))
        assertFalse(CoreProtect.logged(CoreProtect.LOG_FIRST + 1))
        assertTrue(CoreProtect.logged(CoreProtect.LOG_EVERY))
        assertTrue(CoreProtect.logged(3 * CoreProtect.LOG_EVERY))
    }

    @Test
    fun theExitCodeIsTheCores() {
        // protect.ExitCode in apps/android/core/protect/protect.go.
        assertEquals(3, CoreProtect.EXIT_NOT_OUTSIDE)
    }

    @Test
    fun theHelperBesideTheCoreIsAnsweredToo() {
        assertTrue(CoreProtect.accepts(10123, 10123, 5000, 4242, helperPid = 5000))
        assertTrue("before the core runs", CoreProtect.accepts(10123, 10123, 5000, 0, helperPid = 5000))
        assertFalse(CoreProtect.accepts(10200, 10123, 5000, 4242, helperPid = 5000))
        assertFalse(CoreProtect.accepts(10123, 10123, 5001, 4242, helperPid = 5000))
        assertNull(CoreProtect.refusal(10123, 10123, 5000, 4242, helperPid = 5000))
    }
}
