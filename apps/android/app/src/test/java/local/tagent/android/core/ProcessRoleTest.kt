package local.tagent.android.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProcessRoleTest {
    @Test
    fun onlyTheAppsOwnProcessIsTheMainOne() {
        assertTrue(ProcessRole.isMain("local.tagent.android", "local.tagent.android"))
        // A name that cannot be read counts as the main process, so the app never loses its own start-up.
        assertTrue(ProcessRole.isMain(null, "local.tagent.android"))
        assertFalse(ProcessRole.isMain("local.tagent.android:ime", "local.tagent.android"))
        assertFalse(ProcessRole.isMain("local.tagent.android:browser", "local.tagent.android"))
        assertTrue(ProcessRole.isBrowser("local.tagent.android:browser", "local.tagent.android"))
        assertFalse(ProcessRole.isBrowser("local.tagent.android:ime", "local.tagent.android"))
        assertFalse(ProcessRole.isBrowser("local.tagent.android", "local.tagent.android"))
    }
}
