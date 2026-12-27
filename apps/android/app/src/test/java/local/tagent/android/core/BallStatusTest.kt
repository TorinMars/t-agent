package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BallStatusTest {
    private val connectionLevel = mapOf(
        NotifyConnection.OFF to StatusLevel.TRYING,
        NotifyConnection.CONNECTING to StatusLevel.TRYING,
        NotifyConnection.CONNECTED to StatusLevel.WORKING,
        NotifyConnection.UNREACHABLE to StatusLevel.TRYING,
        NotifyConnection.ENGINE_TOO_OLD to StatusLevel.NEEDS_YOU,
        NotifyConnection.MAIN_ENGINE_ONLY to StatusLevel.NEEDS_YOU,
    )

    /** The VPN's level, or null when it adds nothing (off without a problem). */
    private fun vpnLevel(vpn: BallVpn, problem: String?): StatusLevel? = when (vpn) {
        BallVpn.ON -> StatusLevel.WORKING
        BallVpn.STARTING, BallVpn.STOPPING -> StatusLevel.TRYING
        BallVpn.OFF -> if (problem.isNullOrBlank()) null else StatusLevel.NEEDS_YOU
    }

    /** Skipping ads' level, or null when it adds nothing (its service is off in Android's settings). */
    private fun skipLevel(skip: SkipAdsState): StatusLevel? = when (skip) {
        SkipAdsState.OFF -> null
        SkipAdsState.WORKING -> StatusLevel.WORKING
        SkipAdsState.SERVICE_OFF -> StatusLevel.NEEDS_YOU
    }

    @Test
    fun nothingWhileNothingIsOn() {
        for (connection in NotifyConnection.values()) {
            for (needsSignIn in listOf(false, true)) {
                for (problem in listOf(null, "", "  ")) {
                    val status = BallStatus.of(false, needsSignIn, false, connection, BallVpn.OFF, problem, SkipAdsState.OFF)
                    assertNull("$connection $needsSignIn '$problem'", status)
                }
            }
        }
    }

    @Test
    fun aPartThatIsNotInTheStatusLooksOff() {
        for (part in BallPart.values()) assertEquals(PartLook.OFF, BallStatus(StatusLevel.WORKING, emptyList()).look(part))
    }

    @Test
    fun everyCombinationIsTheWorstOfItsParts() {
        val flags = listOf(false, true)
        var cases = 0
        for (notifications in flags) for (needsSignIn in flags) for (mainOnly in flags) for (connection in NotifyConnection.values()) {
            for (vpn in BallVpn.values()) for (problem in listOf(null, "The core stopped")) for (skip in SkipAdsState.values()) {
                val status = BallStatus.of(notifications, needsSignIn, mainOnly, connection, vpn, problem, skip)
                val mine = if (!notifications) null else if (needsSignIn || mainOnly) StatusLevel.NEEDS_YOU else connectionLevel.getValue(connection)
                val levels = listOfNotNull(mine, vpnLevel(vpn, problem), skipLevel(skip))
                val label = "$notifications $needsSignIn $mainOnly $connection $vpn $problem $skip"
                cases++
                if (levels.isEmpty()) {
                    assertNull(label, status)
                    continue
                }
                assertEquals(label, levels.maxByOrNull { it.ordinal }, status!!.level)
                assertEquals(label, levels.size, status.parts.size)
                assertEquals(label, status.level, status.parts.first().level)
                assertTrue(label, status.parts.zipWithNext().all { (a, b) -> a.level.ordinal >= b.level.ordinal })
                // The look of each part: off when it is not on, else the part's level.
                assertEquals(label, mine?.let { PartLook.of(it) } ?: PartLook.OFF, status.look(BallPart.NOTIFICATIONS))
                assertEquals(label, vpnLevel(vpn, problem)?.let { PartLook.of(it) } ?: PartLook.OFF, status.look(BallPart.VPN))
                assertEquals(label, skipLevel(skip)?.let { PartLook.of(it) } ?: PartLook.OFF, status.look(BallPart.SKIP_ADS))
            }
        }
        assertEquals(2 * 2 * 2 * 6 * 4 * 2 * 3, cases)
    }

    @Test
    fun aConnectionWithNothingKnownYetAddsNothingUnlessThePersonIsNeeded() {
        assertNull(BallStatus.of(true, false, false, null, BallVpn.OFF, null, SkipAdsState.OFF))
        val withVpn = BallStatus.of(true, false, false, null, BallVpn.ON, null, SkipAdsState.OFF)!!
        assertEquals(PartLook.OFF, withVpn.look(BallPart.NOTIFICATIONS))
        assertEquals(StatusLevel.NEEDS_YOU, BallStatus.of(true, true, false, null, BallVpn.OFF, null, SkipAdsState.OFF)!!.level)
        assertEquals(StatusLevel.NEEDS_YOU, BallStatus.of(true, false, true, null, BallVpn.OFF, null, SkipAdsState.OFF)!!.level)
    }

    @Test
    fun theMainEngineFlagNeedsThePersonLikeTheState() {
        val status = BallStatus.of(true, false, true, NotifyConnection.CONNECTING, BallVpn.OFF, null, SkipAdsState.OFF)!!
        assertEquals(StatusPart(StatusLevel.NEEDS_YOU, StatusPart.Kind.MAIN_ENGINE_ONLY, StatusScreen.NOTIFICATIONS), status.parts.single())
        assertEquals("signed out comes first", StatusPart.Kind.SIGNED_OUT, BallStatus.of(true, true, true, NotifyConnection.OFF, BallVpn.OFF, null, SkipAdsState.OFF)!!.parts.single().kind)
    }

    @Test
    fun workingWhenEverythingThatIsOnWorks() {
        val both = BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null, SkipAdsState.OFF)!!
        assertEquals(StatusLevel.WORKING, both.level)
        assertEquals(listOf(StatusPart.Kind.CONNECTED, StatusPart.Kind.VPN_ON), both.parts.map { it.kind })
        assertTrue(both.problems.isEmpty())
        assertEquals(StatusLevel.WORKING, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.OFF, null, SkipAdsState.OFF)!!.level)
        assertEquals(StatusLevel.WORKING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, null, SkipAdsState.OFF)!!.level)
        assertEquals("a problem left from before does not count while the VPN runs", StatusLevel.WORKING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.ON, "old", SkipAdsState.OFF)!!.level)
    }

    @Test
    fun tryingWhileSomethingIsTrying() {
        assertEquals(StatusPart.Kind.UNREACHABLE, BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.ON, null, SkipAdsState.OFF)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTING, BallVpn.OFF, null, SkipAdsState.OFF)!!.problems.single().kind)
        assertEquals("the service has not started yet", StatusPart.Kind.CONNECTING, BallStatus.of(true, false, false, NotifyConnection.OFF, BallVpn.OFF, null, SkipAdsState.OFF)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.VPN_STARTING, BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.STARTING, null, SkipAdsState.OFF)!!.problems.single().kind)
        assertEquals(StatusPart.Kind.VPN_STOPPING, BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.STOPPING, null, SkipAdsState.OFF)!!.problems.single().kind)
    }

    @Test
    fun needsYouWhenSomethingStoppedAndNeedsThePerson() {
        val signedOut = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.ON, null, SkipAdsState.OFF)!!
        assertEquals(StatusLevel.NEEDS_YOU, signedOut.level)
        assertEquals(StatusPart(StatusLevel.NEEDS_YOU, StatusPart.Kind.SIGNED_OUT, StatusScreen.NOTIFICATIONS), signedOut.parts.first())
        assertEquals(StatusPart.Kind.MAIN_ENGINE_ONLY, BallStatus.of(true, false, false, NotifyConnection.MAIN_ENGINE_ONLY, BallVpn.OFF, null, SkipAdsState.OFF)!!.parts.single().kind)
        assertEquals(StatusPart.Kind.ENGINE_TOO_OLD, BallStatus.of(true, false, false, NotifyConnection.ENGINE_TOO_OLD, BallVpn.OFF, null, SkipAdsState.OFF)!!.parts.single().kind)
        val vpn = BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "The core stopped", SkipAdsState.OFF)!!
        assertEquals("needs you wins over trying", StatusLevel.NEEDS_YOU, vpn.level)
        assertEquals(listOf(StatusPart.Kind.VPN_STOPPED, StatusPart.Kind.UNREACHABLE), vpn.problems.map { it.kind })
        assertEquals(StatusScreen.VPN, vpn.parts.first().screen)
    }

    @Test
    fun theConnectionComesFirstAmongEquals() {
        val both = BallStatus.of(true, true, false, NotifyConnection.OFF, BallVpn.OFF, "x", SkipAdsState.OFF)!!
        assertEquals(listOf(StatusScreen.NOTIFICATIONS, StatusScreen.VPN), both.parts.map { it.screen })
    }

    @Test
    fun skipAdsIsWorkingOffOrNeedsTheService() {
        val working = BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.OFF, null, SkipAdsState.WORKING)!!
        assertEquals(StatusPart(StatusLevel.WORKING, StatusPart.Kind.SKIP_ON, StatusScreen.SKIP_ADS), working.parts.single())
        assertEquals(BallPart.SKIP_ADS, working.parts.single().part)
        assertTrue(working.problems.isEmpty())
        val needs = BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null, SkipAdsState.SERVICE_OFF)!!
        assertEquals(StatusLevel.NEEDS_YOU, needs.level)
        assertEquals(StatusPart(StatusLevel.NEEDS_YOU, StatusPart.Kind.SKIP_NEEDS_SERVICE, StatusScreen.SKIP_ADS), needs.problems.single())
        assertEquals("the worst comes first", StatusPart.Kind.SKIP_NEEDS_SERVICE, needs.parts.first().kind)
        assertNull(BallStatus.of(false, false, false, NotifyConnection.OFF, BallVpn.OFF, null, SkipAdsState.OFF))
    }

    @Test
    fun theThreePartsOfTheBallAreTheThreeScreens() {
        assertEquals(listOf(BallPart.VPN, BallPart.NOTIFICATIONS, BallPart.SKIP_ADS), BallPart.values().toList())
        assertEquals(listOf(StatusScreen.VPN, StatusScreen.NOTIFICATIONS, StatusScreen.SKIP_ADS), BallPart.values().map { it.screen })
        val all = BallStatus.of(true, false, false, NotifyConnection.CONNECTED, BallVpn.ON, null, SkipAdsState.WORKING)!!
        assertEquals(setOf(BallPart.VPN, BallPart.NOTIFICATIONS, BallPart.SKIP_ADS), all.parts.map { it.part }.toSet())
    }

    @Test
    fun theProblemsOfTheShownPartsOnlyWorstFirst() {
        val status = BallStatus.of(true, false, false, NotifyConnection.UNREACHABLE, BallVpn.OFF, "The core stopped", SkipAdsState.SERVICE_OFF)!!
        assertEquals(listOf(StatusPart.Kind.VPN_STOPPED, StatusPart.Kind.SKIP_NEEDS_SERVICE, StatusPart.Kind.UNREACHABLE), status.problems.map { it.kind })
        assertEquals(listOf(StatusPart.Kind.SKIP_NEEDS_SERVICE, StatusPart.Kind.UNREACHABLE), status.problems(setOf(BallPart.NOTIFICATIONS, BallPart.SKIP_ADS)).map { it.kind })
        assertEquals(listOf(StatusPart.Kind.UNREACHABLE), status.problems(setOf(BallPart.NOTIFICATIONS)).map { it.kind })
        assertTrue(status.problems(emptySet()).isEmpty())
    }

    @Test
    fun theSkipAdsSwitchAndTheServiceMakeItsState() {
        assertEquals(SkipAdsState.OFF, SkipAdsState.of(false, false))
        assertEquals("the switch was just turned off, the service has not gone yet", SkipAdsState.OFF, SkipAdsState.of(false, true))
        assertEquals(SkipAdsState.WORKING, SkipAdsState.of(true, true))
        assertEquals("on in Android's settings but not run by the system", SkipAdsState.SERVICE_OFF, SkipAdsState.of(true, false))
    }

    @Test
    fun androidsListOfEnabledServicesIsReadInBothNameForms() {
        val pkg = "local.tagent.android"
        val cls = "local.tagent.android.SkipAdService"
        assertTrue(AccessibilityList.contains("$pkg/.SkipAdService", pkg, cls))
        assertTrue(AccessibilityList.contains("$pkg/$cls", pkg, cls))
        assertTrue(AccessibilityList.contains("com.other/.Thing:$pkg/.SkipAdService:$pkg/.FloatBallService", pkg, cls))
        assertTrue(AccessibilityList.contains(" $pkg/.SkipAdService ", pkg, cls))
        assertFalse(AccessibilityList.contains("$pkg/.FloatBallService", pkg, cls))
        assertFalse("another app's service of the same name", AccessibilityList.contains("com.other/.SkipAdService", pkg, cls))
        assertFalse(AccessibilityList.contains("", pkg, cls))
        assertFalse(AccessibilityList.contains(null, pkg, cls))
        assertFalse(AccessibilityList.contains("garbage", pkg, cls))
    }
}
