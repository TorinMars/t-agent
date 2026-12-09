package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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
}
