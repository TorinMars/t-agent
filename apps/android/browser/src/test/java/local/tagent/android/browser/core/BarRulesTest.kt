package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BarRulesTest {
    private val long = BarSituation(webPage = true, contentHeight = 5000, fullHeight = 2000, barsHeight = 300)

    @Test fun onlyALongEnoughWebPageLetsTheBarsGo() {
        assertTrue(barsCanHide(long))
        assertTrue(barsCanHide(long.copy(contentHeight = 2300)))
        assertFalse(barsCanHide(long.copy(contentHeight = 2299)))
        assertFalse(barsCanHide(long.copy(contentHeight = 1000)))
        assertFalse(barsCanHide(long.copy(webPage = false)))
    }

    @Test fun findTheAddressBarTheKeyboardAndAScreenReaderKeepThem() {
        for (now in listOf(long.copy(finding = true), long.copy(editingAddress = true), long.copy(keyboard = true), long.copy(touchExploration = true))) {
            assertTrue(barsLocked(now))
            assertFalse(barsCanHide(now))
        }
        assertFalse(barsLocked(long))
    }

    @Test fun theBarsFollowTheFingerBetweenShownAndGone() {
        assertEquals(30f, dragBars(0f, 30f, 150, true))
        assertEquals(150f, dragBars(120f, 90f, 150, true))
        assertEquals(100f, dragBars(150f, -50f, 150, true))
        assertEquals(0f, dragBars(20f, -90f, 150, true))
    }

    @Test fun aPageThatMayNotHideStillLetsThemComeBack() {
        assertEquals(0f, dragBars(0f, 80f, 150, false))
        assertEquals(70f, dragBars(150f, -80f, 150, false))
    }

    @Test fun halfWayBarsEndOnOneSide() {
        assertEquals(0f, settleBars(70f, 150))
        assertEquals(150f, settleBars(80f, 150))
    }

    @Test fun arrivingAtTheTopIsNoticedOnce() {
        assertTrue(reachedTop(40, 0))
        assertFalse(reachedTop(0, 0))
        assertFalse(reachedTop(90, 40))
    }

    @Test fun aSidewaysSwipeIsNotADrag() {
        assertTrue(isVerticalDrag(5f, -40f, 20f))
        assertFalse(isVerticalDrag(50f, 30f, 20f))
        assertFalse(isVerticalDrag(0f, 10f, 20f))
    }

    @Test fun theEdgesAreThinStrips() {
        assertTrue(isAtEdge(5f, 2000, 30))
        assertTrue(isAtEdge(1980f, 2000, 30))
        assertFalse(isAtEdge(1000f, 2000, 30))
    }
}
