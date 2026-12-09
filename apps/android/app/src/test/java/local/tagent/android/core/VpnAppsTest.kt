package local.tagent.android.core

import local.tagent.android.core.VpnApps.Mode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnAppsTest {
    private val own = "local.tagent.android"

    @Test
    fun packageNames() {
        assertTrue(VpnApps.isPackageName("com.example.app"))
        assertTrue(VpnApps.isPackageName("org.a_b.c1"))
        for (bad in listOf("", "nodots", "1a.b", "a..b", "a.b-c", "a b.c", "a.b.", "com." + "a".repeat(260))) assertFalse(bad, VpnApps.isPackageName(bad))
    }

    @Test
    fun parseAndWriteRoundTrip() {
        val selection = VpnApps.parse("""{"mode":"allow","packages":["org.b.app","com.a.app","com.a.app","bad name"]}""")!!
        assertEquals(Mode.ALLOW, selection.mode)
        assertEquals(listOf("com.a.app", "org.b.app"), selection.packages)
        assertEquals(selection, VpnApps.parse(VpnApps.toJson(selection)))
        assertEquals("""{"mode":"allow","packages":["com.a.app","org.b.app"]}""", VpnApps.toJson(selection))
    }

    @Test
    fun parseRefusesWhatIsNotASelection() {
        for (bad in listOf(null, "", "x", "[]", """{"mode":"some","packages":[]}""", """{"mode":"all"}""", """{"packages":[]}""")) assertNull(bad, VpnApps.parse(bad))
    }

    @Test
    fun theOwnPackageIsAnAppLikeAnyOther() {
        val selection = VpnApps.parse("""{"mode":"deny","packages":["$own","com.a.app"]}""")!!
        assertEquals(listOf("com.a.app", own), selection.packages)
        assertEquals(listOf("com.a.app"), VpnApps.toggle(selection, own).packages)
        assertEquals(listOf(own), VpnApps.toggle(VpnApps.Selection(Mode.ALLOW, emptyList()), own).packages)
        assertEquals(listOf(own), VpnApps.selection(Mode.ALLOW, listOf(own)).packages)
    }

    @Test
    fun theOwnAppIsCarriedAsChosen() {
        assertTrue(VpnApps.carries(VpnApps.Selection.DEFAULT, own))
        assertTrue(VpnApps.carries(VpnApps.Selection(Mode.DENY, listOf("com.a.app")), own))
        assertFalse(VpnApps.carries(VpnApps.Selection(Mode.DENY, listOf(own)), own))
        assertFalse(VpnApps.carries(VpnApps.Selection(Mode.ALLOW, listOf("com.a.app")), own))
        assertTrue(VpnApps.carries(VpnApps.Selection(Mode.ALLOW, listOf(own)), own))
    }

    @Test
    fun toggleAddsAndRemovesAndStopsAtTheLimit() {
        var selection = VpnApps.Selection.DEFAULT.copy(mode = Mode.ALLOW)
        selection = VpnApps.toggle(selection, "org.b.app")
        selection = VpnApps.toggle(selection, "com.a.app")
        assertEquals(listOf("com.a.app", "org.b.app"), selection.packages)
        selection = VpnApps.toggle(selection, "org.b.app")
        assertEquals(listOf("com.a.app"), selection.packages)
        assertEquals(selection, VpnApps.toggle(selection, "not valid"))
        val full = VpnApps.Selection(Mode.ALLOW, (1..VpnApps.MAX_PACKAGES).map { "com.example.app%04d".format(it) })
        assertEquals(full, VpnApps.toggle(full, "com.example.extra"))
        assertEquals(VpnApps.MAX_PACKAGES - 1, VpnApps.toggle(full, full.packages[3]).packages.size)
    }

    @Test
    fun selectionCutsAtTheLimit() {
        val many = (1..600).map { "com.example.app%04d".format(it) }
        assertEquals(500, VpnApps.selection(Mode.DENY, many).packages.size)
    }

    @Test
    fun allAppsLeavesNoAppOutsideTheOwnIncluded() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.ALL, listOf("com.a.app")))
        assertEquals(emptyList<String>(), scope.allowed)
        assertEquals(emptyList<String>(), scope.disallowed)
        assertFalse(scope.empty)
    }

    @Test
    fun denyKeepsOutOnlyTheChosenApps() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.DENY, listOf("org.b.app", "com.a.app")))
        assertEquals(emptyList<String>(), scope.allowed)
        assertEquals(listOf("com.a.app", "org.b.app"), scope.disallowed)
        assertEquals(listOf("com.a.app", own), VpnApps.scope(VpnApps.Selection(Mode.DENY, listOf(own, "com.a.app"))).disallowed)
    }

    @Test
    fun allowListsOnlyTheSelectedAppsTheOwnWhenTicked() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("org.b.app", "com.a.app")))
        assertEquals(listOf("org.b.app", "com.a.app"), scope.allowed)
        assertEquals(emptyList<String>(), scope.disallowed)
        assertFalse(scope.empty)
        assertEquals(listOf("com.a.app", own), VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("com.a.app", own))).allowed)
        assertFalse(VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf(own))).empty)
    }

    @Test
    fun unknownPackagesAreSkippedAndAnEmptyAllowListIsFlagged() {
        val installed = { name: String -> name == "com.a.app" }
        val some = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("com.a.app", "gone.app.one")), installed)
        assertEquals(listOf("com.a.app"), some.allowed)
        val none = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("gone.app.one")), installed)
        assertTrue(none.empty)
        assertTrue(VpnApps.scope(VpnApps.Selection(Mode.ALLOW, emptyList())).empty)
        assertEquals(emptyList<String>(), VpnApps.scope(VpnApps.Selection(Mode.DENY, listOf("gone.app.one")), installed).disallowed)
    }

    @Test
    fun summaryLines() {
        assertEquals("All apps", VpnApps.summary(VpnApps.Selection.DEFAULT))
        assertEquals("Only 1 selected app", VpnApps.summary(VpnApps.Selection(Mode.ALLOW, listOf("a.b"))))
        assertEquals("Only 2 selected apps", VpnApps.summary(VpnApps.Selection(Mode.ALLOW, listOf("a.b", "c.d"))))
        assertEquals("All apps except 0", VpnApps.summary(VpnApps.Selection(Mode.DENY, emptyList())))
    }

    @Test
    fun captureWidensTheTunnelAndSaysHowToRouteTheAddedApps() {
        val installed = { name: String -> name != "gone.app" }
        // All apps: nothing changes, and nothing is kept out (T-Agent included).
        val all = VpnApps.captureScope(VpnApps.Selection(VpnApps.Mode.ALL, emptyList()), listOf("com.a"), installed)
        assertNull(all.routing)
        assertEquals(emptyList<String>(), all.scope.disallowed)
        assertEquals(emptyList<String>(), all.scope.allowed)
        // All except: a capture app that was kept out joins; the kept-out apps connect directly.
        val deny = VpnApps.Selection(VpnApps.Mode.DENY, listOf("com.a", "com.b"))
        val denyCapture = VpnApps.captureScope(deny, listOf("com.a"), installed)
        assertEquals(listOf("com.b"), denyCapture.scope.disallowed)
        assertEquals(VpnApps.Routing("DenySelected", listOf("com.a", "com.b")), denyCapture.routing)
        assertNull(VpnApps.captureScope(deny, listOf("com.c"), installed).routing) // already inside
        assertEquals(emptyList<String>(), VpnApps.captureScope(deny, emptyList(), installed).scope.disallowed) // every app
        // T-Agent kept out by the choice joins for capture like any other app.
        val denyOwn = VpnApps.captureScope(VpnApps.Selection(VpnApps.Mode.DENY, listOf(own)), listOf(own), installed)
        assertEquals(emptyList<String>(), denyOwn.scope.disallowed)
        assertEquals(VpnApps.Routing("DenySelected", listOf(own)), denyOwn.routing)
        // Only selected: capture apps are added and connect directly, T-Agent too when it is a capture app.
        val allow = VpnApps.Selection(VpnApps.Mode.ALLOW, listOf("com.a"))
        val allowCapture = VpnApps.captureScope(allow, listOf("com.c", own, "gone.app"), installed)
        assertEquals(listOf("com.a", "com.c", own), allowCapture.scope.allowed)
        assertEquals(VpnApps.Routing("AcceptSelected", listOf("com.a")), allowCapture.routing)
        assertNull(VpnApps.captureScope(allow, listOf("com.a"), installed).routing)
        val allowEvery = VpnApps.captureScope(allow, emptyList(), installed)
        assertEquals(emptyList<String>(), allowEvery.scope.allowed)
        assertEquals(emptyList<String>(), allowEvery.scope.disallowed)
        assertEquals(VpnApps.Routing("AcceptSelected", listOf("com.a")), allowEvery.routing)
    }
}
