package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SelfRouteTest {
    private val own = "local.tagent.android"

    @Test
    fun theRememberedChoiceHoldsForTheSameVersionOnly() {
        assertTrue(SelfRoute.remembered(2229001L, 2229001L))
        assertFalse("a new version tries again", SelfRoute.remembered(2229001L, 2229002L))
        assertFalse("nothing remembered", SelfRoute.remembered(null, 2229001L))
    }

    @Test
    fun insideFollowsTheBuildersLists() {
        assertTrue("all apps", SelfRoute.inside(VpnApps.Scope(emptyList(), emptyList(), false), own))
        assertFalse("all except T-Agent", SelfRoute.inside(VpnApps.Scope(emptyList(), listOf(own), false), own))
        assertTrue("all except another", SelfRoute.inside(VpnApps.Scope(emptyList(), listOf("com.example.a"), false), own))
        assertTrue("only T-Agent and another", SelfRoute.inside(VpnApps.Scope(listOf("com.example.a", own), emptyList(), false), own))
        assertFalse("only another", SelfRoute.inside(VpnApps.Scope(listOf("com.example.a"), emptyList(), false), own))
    }

    @Test
    fun outsideTakesTheOwnPackageOutOfEveryKindOfList() {
        assertEquals(VpnApps.Scope(emptyList(), listOf(own), false), SelfRoute.outside(VpnApps.Scope(emptyList(), emptyList(), false), own))
        assertEquals(VpnApps.Scope(emptyList(), listOf("com.example.a", own), false), SelfRoute.outside(VpnApps.Scope(emptyList(), listOf("com.example.a"), false), own))
        val already = VpnApps.Scope(emptyList(), listOf(own), false)
        assertEquals(already, SelfRoute.outside(already, own))
        assertEquals(VpnApps.Scope(listOf("com.example.a"), emptyList(), false), SelfRoute.outside(VpnApps.Scope(listOf("com.example.a", own), emptyList(), false), own))
        // Only T-Agent was chosen: nothing is left, and the VPN must not start (an empty allow list would carry every app).
        assertEquals(VpnApps.Scope(emptyList(), emptyList(), true), SelfRoute.outside(VpnApps.Scope(listOf(own), emptyList(), false), own))
        for (scope in listOf(VpnApps.Scope(emptyList(), emptyList(), false), VpnApps.Scope(emptyList(), listOf("com.example.a"), false), VpnApps.Scope(listOf("com.example.a", own), emptyList(), false))) {
            assertFalse(SelfRoute.inside(SelfRoute.outside(scope, own), own))
        }
    }

    @Test
    fun theFallbackIsTakenOnlyForTheCoresVerdictAndOnlyFromInside() {
        assertTrue(SelfRoute.fallBack(selfInside = true, exitCode = CoreProtect.EXIT_NOT_OUTSIDE, log = ""))
        assertFalse("outside already: never again, so it cannot loop", SelfRoute.fallBack(selfInside = false, exitCode = CoreProtect.EXIT_NOT_OUTSIDE, log = ""))
        assertFalse("any other end of the core (a bad profile)", SelfRoute.fallBack(selfInside = true, exitCode = 1, log = "protect: a protected connection to 1.2.3.4:443 got no answer in 5s"))
        assertFalse("killed", SelfRoute.fallBack(selfInside = true, exitCode = 137, log = ""))
        val unanswered = "time=\"x\" level=warning msg=\"protect: a protected connection to 104.16.179.112:443 got no answer in 5s (local address 192.168.1.5:40000, mark 0x30064, protected bit set)\""
        assertTrue("no answer in time, and the core said why", SelfRoute.fallBack(selfInside = true, exitCode = null, log = unanswered))
        assertTrue(SelfRoute.fallBack(selfInside = true, exitCode = null, log = "protect: protected connections get no answer (2 unanswered, none connected)"))
        assertFalse("no answer in time for another reason", SelfRoute.fallBack(selfInside = true, exitCode = null, log = "level=info msg=\"Start initial configuration in progress\""))
        assertFalse(SelfRoute.fallBack(selfInside = false, exitCode = null, log = unanswered))
        assertFalse("a protected connection connected after it", SelfRoute.fallBack(selfInside = true, exitCode = null, log = unanswered + "\nprotect: protected connections work: the first one connected to 1.1.1.1:443"))
    }
}
