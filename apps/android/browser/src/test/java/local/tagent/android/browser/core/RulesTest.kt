package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.TimeZone

class RulesTest {
    private val camera = listOf(SiteKind.CAMERA)
    private val both = listOf(SiteKind.CAMERA, SiteKind.MICROPHONE)

    @Test fun sitesAskUnlessAnAnswerIsKept() {
        assertEquals(SiteStep.ASK, siteStep(camera, { null }, false))
        assertEquals(SiteStep.GRANT, siteStep(camera, { SiteAnswer.ALLOW }, false))
        assertEquals(SiteStep.DENY, siteStep(camera, { SiteAnswer.BLOCK }, false))
        assertEquals(SiteStep.ASK, siteStep(both, { if (it == SiteKind.CAMERA) SiteAnswer.ALLOW else null }, false))
        assertEquals(SiteStep.DENY, siteStep(emptyList(), { SiteAnswer.ALLOW }, false))
    }

    @Test fun aPrivateTabUsesNoKeptAllow() {
        assertEquals(SiteStep.ASK, siteStep(camera, { SiteAnswer.ALLOW }, true))
        assertEquals(SiteStep.DENY, siteStep(camera, { SiteAnswer.BLOCK }, true))
    }

    @Test fun suggestionsRankTheHostFirstAndListAnAddressOnce() {
        val bookmarks = listOf(Suggestion("https://other.example/news", "News", true))
        val history = listOf(Suggestion("https://news.example/", "Daily", false), Suggestion("https://other.example/news/", "News", false))
        val found = suggest("news", bookmarks, history)
        assertEquals(listOf("https://news.example/", "https://other.example/news"), found.map { it.url })
        assertEquals(emptyList<Suggestion>(), suggest(" ", bookmarks, history))
    }

    @Test fun daysAreLocalCalendarDays() {
        val zone = TimeZone.getTimeZone("UTC")
        val midnight = 86_400_000L * 100
        assertEquals(0, daysAgo(midnight + 1, midnight + 5, zone))
        assertEquals(1, daysAgo(midnight - 1, midnight + 1, zone))
        assertEquals("Ex", tileText("example", "https://a.example/"))
        assertEquals("Sh", tileText("", "https://shop.example/"))
    }
}
