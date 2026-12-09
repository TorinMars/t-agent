package local.tagent.android.core

import local.tagent.android.core.VpnEngine.Failure
import local.tagent.android.core.VpnEngine.ProfileResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VpnEngineTest {
    @Test
    fun addresses() {
        assertEquals("https://t.example.com/api/android-app/vpn-profile", VpnEngine.profileUrl("https://t.example.com/"))
        assertEquals("https://t.example.com/api/android-app/vpn-profile?refresh=1", VpnEngine.profileUrl("https://t.example.com", refresh = true))
        assertEquals("http://10.0.0.5:3000/api/android-app/vpn-apps", VpnEngine.appsUrl("http://10.0.0.5:3000"))
    }

    @Test
    fun aNewProfileKeepsItsEtag() {
        val result = VpnEngine.profileResult(200, "\"abc\"", "proxies: []") as ProfileResult.Updated
        assertEquals("proxies: []", result.text)
        assertEquals("\"abc\"", result.etag)
        assertNull((VpnEngine.profileResult(200, "", "x") as ProfileResult.Updated).etag)
        assertNull((VpnEngine.profileResult(200, "e".repeat(300), "x") as ProfileResult.Updated).etag)
    }

    @Test
    fun notModifiedKeepsTheCopy() {
        assertTrue(VpnEngine.profileResult(304, null, "") is ProfileResult.NotModified)
    }

    private fun reason(status: Int, body: String = ""): Failure = (VpnEngine.profileResult(status, null, body) as ProfileResult.Failed).reason

    @Test
    fun failuresAreTold() {
        assertEquals(Failure.UNREACHABLE, reason(0))
        assertEquals(Failure.SIGN_IN, reason(401))
        assertEquals(Failure.SIGN_IN, reason(403))
        assertEquals(Failure.NO_SUBSCRIPTION, reason(404, """{"error":"VPN_NO_SUBSCRIPTION","message":"x"}"""))
        assertEquals(Failure.SIGN_IN, reason(404, "Not Found"))
        assertEquals(Failure.UNAVAILABLE, reason(502, """{"error":"VPN_PROFILE_UNAVAILABLE"}"""))
        assertEquals(Failure.OTHER, reason(500))
        assertEquals(Failure.OTHER, reason(200.let { 429 }))
        assertTrue(VpnEngine.profileResult(200, null, "  ") is ProfileResult.Failed)
        // An engine that is not the main one refuses the app.
        val refused = VpnEngine.profileResult(409, null, """{"error":"APP_MAIN_ENGINE_ONLY","main":{"name":"T01"}}""") as ProfileResult.Failed
        assertEquals(Failure.MAIN_ENGINE_ONLY, refused.reason)
        assertEquals("T01", refused.main)
        assertEquals(Failure.OTHER, reason(409, """{"error":"SOMETHING_ELSE"}"""))
        assertEquals("Sign in to the main engine T01 to update the profile. The saved profile is used.", VpnEngine.failureText(Failure.MAIN_ENGINE_ONLY, true, "T01"))
    }

    @Test
    fun refreshRule() {
        val hour = 3_600_000L
        assertTrue(VpnEngine.shouldRefresh(null, 10))
        assertFalse(VpnEngine.shouldRefresh(1000, 1000 + 5 * hour))
        assertTrue(VpnEngine.shouldRefresh(1000, 1000 + 6 * hour))
        assertTrue(VpnEngine.shouldRefresh(5000, 1000))
    }

    @Test
    fun failureTextsMentionTheCopyOnlyWhenThereIsOne() {
        assertTrue(VpnEngine.failureText(Failure.UNAVAILABLE, true).contains("saved profile is used"))
        assertFalse(VpnEngine.failureText(Failure.UNAVAILABLE, false).contains("saved profile"))
        assertTrue(VpnEngine.failureText(Failure.NO_SUBSCRIPTION, false).contains("Settings"))
    }
}
