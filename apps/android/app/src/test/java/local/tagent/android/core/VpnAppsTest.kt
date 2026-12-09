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
        val selection = VpnApps.parse("""{"mode":"allow","packages":["org.b.app","com.a.app","com.a.app","bad name"]}""", own)!!
        assertEquals(Mode.ALLOW, selection.mode)
        assertEquals(listOf("com.a.app", "org.b.app"), selection.packages)
        assertEquals(selection, VpnApps.parse(VpnApps.toJson(selection), own))
        assertEquals("""{"mode":"allow","packages":["com.a.app","org.b.app"]}""", VpnApps.toJson(selection))
    }

    @Test
    fun parseRefusesWhatIsNotASelection() {
        for (bad in listOf(null, "", "x", "[]", """{"mode":"some","packages":[]}""", """{"mode":"all"}""", """{"packages":[]}""")) assertNull(bad, VpnApps.parse(bad, own))
    }

    @Test
    fun theOwnPackageIsNeverKept() {
        val selection = VpnApps.parse("""{"mode":"deny","packages":["$own","com.a.app"]}""", own)!!
        assertEquals(listOf("com.a.app"), selection.packages)
        assertEquals(selection, VpnApps.toggle(selection, own, own))
    }

    @Test
    fun toggleAddsAndRemovesAndStopsAtTheLimit() {
        var selection = VpnApps.Selection.DEFAULT.copy(mode = Mode.ALLOW)
        selection = VpnApps.toggle(selection, "org.b.app", own)
        selection = VpnApps.toggle(selection, "com.a.app", own)
        assertEquals(listOf("com.a.app", "org.b.app"), selection.packages)
        selection = VpnApps.toggle(selection, "org.b.app", own)
        assertEquals(listOf("com.a.app"), selection.packages)
        assertEquals(selection, VpnApps.toggle(selection, "not valid", own))
        val full = VpnApps.Selection(Mode.ALLOW, (1..VpnApps.MAX_PACKAGES).map { "com.example.app%04d".format(it) })
        assertEquals(full, VpnApps.toggle(full, "com.example.extra", own))
        assertEquals(VpnApps.MAX_PACKAGES - 1, VpnApps.toggle(full, full.packages[3], own).packages.size)
    }

    @Test
    fun selectionCutsAtTheLimit() {
        val many = (1..600).map { "com.example.app%04d".format(it) }
        assertEquals(500, VpnApps.selection(Mode.DENY, many, own).packages.size)
    }

    @Test
    fun allAppsLeavesOnlyTheOwnAppOutside() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.ALL, listOf("com.a.app")), own)
        assertEquals(emptyList<String>(), scope.allowed)
        assertEquals(listOf(own), scope.disallowed)
        assertFalse(scope.empty)
    }

    @Test
    fun denyKeepsTheOwnAppOutsideToo() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.DENY, listOf("org.b.app", "com.a.app")), own)
        assertEquals(emptyList<String>(), scope.allowed)
        assertEquals(listOf("com.a.app", "local.tagent.android", "org.b.app"), scope.disallowed)
    }

    @Test
    fun allowListsOnlyTheSelectedAppsAndNeverTheOwn() {
        val scope = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("org.b.app", "com.a.app")), own)
        assertEquals(listOf("org.b.app", "com.a.app"), scope.allowed)
        assertEquals(emptyList<String>(), scope.disallowed)
        assertFalse(scope.empty)
    }

    @Test
    fun unknownPackagesAreSkippedAndAnEmptyAllowListIsFlagged() {
        val installed = { name: String -> name == "com.a.app" }
        val some = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("com.a.app", "gone.app.one")), own, installed)
        assertEquals(listOf("com.a.app"), some.allowed)
        val none = VpnApps.scope(VpnApps.Selection(Mode.ALLOW, listOf("gone.app.one")), own, installed)
        assertTrue(none.empty)
        assertTrue(VpnApps.scope(VpnApps.Selection(Mode.ALLOW, emptyList()), own).empty)
        assertEquals(listOf(own), VpnApps.scope(VpnApps.Selection(Mode.DENY, listOf("gone.app.one")), own, installed).disallowed)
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
        val own = "local.tagent.android"
        val installed = { name: String -> name != "gone.app" }
        // All apps: nothing changes.
        val all = VpnApps.captureScope(VpnApps.Selection(VpnApps.Mode.ALL, emptyList()), own, listOf("com.a"), installed)
        assertNull(all.routing)
        assertEquals(listOf(own), all.scope.disallowed)
        // All except: a capture app that was kept out joins; the kept-out apps connect directly.
        val deny = VpnApps.Selection(VpnApps.Mode.DENY, listOf("com.a", "com.b"))
        val denyCapture = VpnApps.captureScope(deny, own, listOf("com.a"), installed)
        assertEquals(listOf("com.b", own).sorted(), denyCapture.scope.disallowed)
        assertEquals(VpnApps.Routing("DenySelected", listOf("com.a", "com.b")), denyCapture.routing)
        assertNull(VpnApps.captureScope(deny, own, listOf("com.c"), installed).routing) // already inside
        assertEquals(listOf(own), VpnApps.captureScope(deny, own, emptyList(), installed).scope.disallowed) // every app
        // Only selected: capture apps are added and connect directly; the own app stays out.
        val allow = VpnApps.Selection(VpnApps.Mode.ALLOW, listOf("com.a"))
        val allowCapture = VpnApps.captureScope(allow, own, listOf("com.c", own, "gone.app"), installed)
        assertEquals(listOf("com.a", "com.c"), allowCapture.scope.allowed)
        assertEquals(VpnApps.Routing("AcceptSelected", listOf("com.a")), allowCapture.routing)
        assertNull(VpnApps.captureScope(allow, own, listOf("com.a"), installed).routing)
        val allowEvery = VpnApps.captureScope(allow, own, emptyList(), installed)
        assertEquals(emptyList<String>(), allowEvery.scope.allowed)
        assertEquals(listOf(own), allowEvery.scope.disallowed)
        assertEquals(VpnApps.Routing("AcceptSelected", listOf("com.a")), allowEvery.routing)
    }
}
