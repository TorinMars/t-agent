package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BrowserSyncLinkTest {
    private val link = BrowserSyncLink.Link("https://a.example", "secret", "engine-1")

    @Test fun theFileRoundTripsAndDamageIsNoLink() {
        assertEquals(link, BrowserSyncLink.read(BrowserSyncLink.write(link)))
        assertNull(BrowserSyncLink.read(null))
        assertNull(BrowserSyncLink.read("{"))
        assertNull(BrowserSyncLink.read("{\"base\":\"x\",\"token\":\"\",\"engine\":\"e\"}"))
    }

    @Test fun aTokenIsKeptOnlyForTheSameEngine() {
        assertEquals("http://lan.example", BrowserSyncLink.keep(link, "engine-1", "http://lan.example", false)!!.base)
        assertNull(BrowserSyncLink.keep(link, "engine-2", link.base, false))
        assertNull(BrowserSyncLink.keep(link, "engine-1", link.base, true))
        assertNull(BrowserSyncLink.keep(null, "engine-1", link.base, false))
    }

    @Test fun theEngineIsNamedByItsIdElseItsAddress() {
        assertEquals("id-1", BrowserSyncLink.engineKey(SavedEngine("n", "id-1", listOf("https://a.example"))))
        assertEquals("https://a.example", BrowserSyncLink.engineKey(SavedEngine("n", "", listOf("https://a.example"))))
    }

    @Test fun answersWithoutATokenAreStates() {
        assertEquals("tok", BrowserSyncLink.tokenOf("{\"token\":\"tok\"}"))
        assertNull(BrowserSyncLink.tokenOf("{}"))
        assertEquals(BrowserSyncLink.UNREACHABLE, BrowserSyncLink.failure(null))
        assertEquals(BrowserSyncLink.SIGNED_OUT, BrowserSyncLink.failure(401))
        assertEquals(BrowserSyncLink.SIGNED_OUT, BrowserSyncLink.failure(409))
        assertEquals(BrowserSyncLink.OLD, BrowserSyncLink.failure(404))
    }
}
