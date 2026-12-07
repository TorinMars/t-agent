package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VersionCompareTest {
    @Test
    fun newerVersions() {
        assertTrue(VersionCompare.isNewer("2.214.0", "2.213.1"))
        assertTrue(VersionCompare.isNewer("2.213.1", "2.213.0"))
        assertTrue(VersionCompare.isNewer("3.0.0", "2.999.999"))
        assertTrue(VersionCompare.isNewer("2.10.0", "2.9.0"))
        assertTrue(VersionCompare.isNewer("2.213.0.1", "2.213.0"))
        assertTrue(VersionCompare.isNewer("v2.214.0", "2.213.0"))
    }

    @Test
    fun notNewer() {
        assertFalse(VersionCompare.isNewer("2.213.0", "2.213.0"))
        assertFalse(VersionCompare.isNewer("2.213.0", "2.214.0"))
        assertFalse(VersionCompare.isNewer("2.9.0", "2.10.0"))
        assertFalse(VersionCompare.isNewer("2.213", "2.213.0"))
        assertFalse(VersionCompare.isNewer("2.213.0-beta", "2.213.0"))
    }

    @Test
    fun noVersionIsNeverNewer() {
        assertFalse(VersionCompare.isNewer(null, "2.213.0"))
        assertFalse(VersionCompare.isNewer("2.214.0", null))
        assertFalse(VersionCompare.isNewer("abc", "2.213.0"))
        assertFalse(VersionCompare.isNewer("", "2.213.0"))
        assertFalse(VersionCompare.isNewer("2..1", "2.0.0"))
        assertFalse(VersionCompare.isNewer("1.2.3.4.5", "1.0.0"))
        assertFalse(VersionCompare.isNewer("99999999999.0.0", "1.0.0"))
    }

    @Test
    fun compareAndParts() {
        assertEquals(0, VersionCompare.compare("1.2", "1.2.0"))
        assertEquals(-1, VersionCompare.compare("1.2.3", "1.2.4"))
        assertNull(VersionCompare.compare("x", "1.0"))
        assertEquals(listOf(2, 213, 0), VersionCompare.parts(" 2.213.0 "))
        assertEquals(listOf(2, 213, 0), VersionCompare.parts("2.213.0+build5"))
    }
}
