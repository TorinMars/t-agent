package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateTest {
    private val hash = "ab019e86cba51b88f5c4f2a01a33cae081e2ff572db534a67affec38069f09b9"

    private fun info(vararg pairs: Pair<String, Any?>): Map<String, Any?> =
        mapOf<String, Any?>("available" to true, "version" to "2.215.0", "size" to 5124197.0, "sha256" to hash) + pairs

    @Test
    fun addresses() {
        assertEquals("https://t01.example.com/api/system/android-app", AppUpdate.infoUrl("https://t01.example.com/"))
        assertEquals("http://10.0.0.2:3000/t/api/system/android-app/apk", AppUpdate.apkUrl("http://10.0.0.2:3000/t"))
    }

    @Test
    fun checksAtMostEveryThirtyMinutes() {
        assertTrue(AppUpdate.shouldCheck(null, 1000))
        assertFalse(AppUpdate.shouldCheck(1000, 1000 + AppUpdate.CHECK_INTERVAL_MS - 1))
        assertTrue(AppUpdate.shouldCheck(1000, 1000 + AppUpdate.CHECK_INTERVAL_MS))
        assertTrue("the clock went back", AppUpdate.shouldCheck(5000, 1000))
    }

    @Test
    fun offersOnlyACheckedNewerVersion() {
        assertEquals(UpdateOffer("2.215.0", 5124197, hash), AppUpdate.offer(info(), "2.214.0", null))
        assertNull("the same version", AppUpdate.offer(info(), "2.215.0", null))
        assertNull("an older version", AppUpdate.offer(info(), "2.216.0", null))
        assertNull("refused before", AppUpdate.offer(info(), "2.214.0", "2.215.0"))
        assertEquals("another version than the refused one", "2.215.0", AppUpdate.offer(info(), "2.214.0", "2.214.5")?.version)
        assertNull("not available", AppUpdate.offer(info("available" to false), "2.214.0", null))
        assertNull("no hash", AppUpdate.offer(info("sha256" to null), "2.214.0", null))
        assertNull("a short hash", AppUpdate.offer(info("sha256" to "abc"), "2.214.0", null))
        assertNull("an upper-case hash", AppUpdate.offer(info("sha256" to hash.uppercase()), "2.214.0", null))
        assertNull("no size", AppUpdate.offer(info("size" to null), "2.214.0", null))
        assertNull("an empty file", AppUpdate.offer(info("size" to 0.0), "2.214.0", null))
        assertNull("too large", AppUpdate.offer(info("size" to (AppUpdate.MAX_SIZE + 1).toDouble()), "2.214.0", null))
        assertNull("a fraction", AppUpdate.offer(info("size" to 10.5), "2.214.0", null))
        assertNull("a path in the version", AppUpdate.offer(info("version" to "../2.215.0"), "2.214.0", null))
        assertNull("a fourth part", AppUpdate.offer(info("version" to "2.215.0.1"), "2.214.0", null))
        assertNull("not a map", AppUpdate.offer(listOf(1), "2.214.0", null))
        assertNull(AppUpdate.offer(null, "2.214.0", null))
    }

    // ---- "Check for updates" (AppUpdate.checkState)

    private val releaseUrl = "https://github.com/owner/repo/releases/tag/v2.218.1"

    private fun check(
        info: Any? = info(),
        current: String = "2.214.0",
        ready: String? = null,
        reachable: Boolean = true,
        refused: String? = null,
        engineVersion: String? = null,
        mainEngineOnly: String? = null,
    ) = AppUpdate.checkState(current, info, ready, reachable, refused, engineVersion, mainEngineOnly)

    @Test
    fun checkStateMainEngineOnly() {
        // The engine is not the main one and refused the app: no offer, "Sign in to the main engine T01".
        assertEquals(UpdateCheck(UpdateCheckState.MAIN_ENGINE_ONLY, "T01"), check(null, reachable = false, mainEngineOnly = "T01"))
        assertEquals(UpdateCheck(UpdateCheckState.MAIN_ENGINE_ONLY, "T01"), check(null, mainEngineOnly = "T01", engineVersion = "2.230.0"))
        // A newer app downloaded before can still be installed.
        assertEquals(UpdateCheck(UpdateCheckState.DOWNLOADED, "2.215.0"), check(null, ready = "2.215.0", reachable = false, mainEngineOnly = "T01"))
    }

    @Test
    fun checkStateUpToDate() {
        val same = info("version" to "2.215.0")
        assertEquals(UpdateCheck(UpdateCheckState.UP_TO_DATE, "2.215.0"), check(same, current = "2.215.0"))
        assertEquals(UpdateCheck(UpdateCheckState.UP_TO_DATE, "2.215.0"), check(same, current = "2.215.0", engineVersion = "2.215.0"))
        // The engine's own version decides when it is known: the engine and the app agree, whatever the offered file says.
        assertEquals(UpdateCheck(UpdateCheckState.UP_TO_DATE, "2.215.0"), check(info("version" to "2.214.0"), current = "2.215.0", engineVersion = "2.215.0"))
    }

    @Test
    fun checkStateEngineNewerButTheSameApp() {
        // A release that did not change the app offers the app that is installed: the engine is newer, the app is up to date.
        assertEquals(UpdateCheck(UpdateCheckState.UP_TO_DATE, "2.215.0"), check(info("version" to "2.215.0"), current = "2.215.0", engineVersion = "2.216.0"))
    }

    @Test
    fun checkStateAvailableAndDownloaded() {
        assertEquals(UpdateCheck(UpdateCheckState.AVAILABLE, "2.215.0"), check())
        assertEquals("a download older than the offer does not count", UpdateCheck(UpdateCheckState.AVAILABLE, "2.215.0"), check(ready = "2.214.5"))
        assertEquals(UpdateCheck(UpdateCheckState.DOWNLOADED, "2.215.0"), check(ready = "2.215.0"))
        // Downloaded, and the engine offers nothing newer or does not answer: still installable.
        assertEquals(UpdateCheck(UpdateCheckState.DOWNLOADED, "2.215.0"), check(info("available" to false), ready = "2.215.0"))
        assertEquals(UpdateCheck(UpdateCheckState.DOWNLOADED, "2.215.0"), check(null, ready = "2.215.0", reachable = false))
        assertEquals("a download that is not newer is nothing", UpdateCheckState.UNREACHABLE, check(null, ready = "2.214.0", reachable = false).state)
    }

    @Test
    fun checkStateEngineOlder() {
        // The engine's own version is known: the text names it.
        assertEquals(UpdateCheck(UpdateCheckState.ENGINE_OLDER, "2.213.0"), check(info("version" to "2.213.0"), current = "2.214.0", engineVersion = "2.213.0"))
        // Not known: the app the engine offers is older than this one.
        assertEquals(UpdateCheck(UpdateCheckState.ENGINE_OLDER, "2.213.0"), check(info("version" to "2.213.0"), current = "2.214.0"))
        // Older engine and a failed fetch: the engine being older is the answer.
        assertEquals(UpdateCheckState.ENGINE_OLDER, check(info("version" to "2.213.0", "fetch_error" to "ANDROID_APP_NOT_RELEASED"), current = "2.214.0", engineVersion = "2.213.1").state)
    }

    @Test
    fun checkStateFetching() {
        val fetching = mapOf<String, Any?>("available" to false, "fetching" to true)
        assertEquals(UpdateCheck(UpdateCheckState.FETCHING), check(fetching))
        assertEquals(UpdateCheck(UpdateCheckState.FETCHING, "2.215.0"), check(fetching, engineVersion = "2.215.0"))
        // An older app is still offered while the engine fetches its own version.
        assertEquals(UpdateCheckState.FETCHING, check(info("version" to "2.214.0", "fetching" to true), current = "2.214.0").state)
    }

    @Test
    fun checkStateFetchError() {
        val failed = mapOf<String, Any?>("available" to false, "fetch_error" to "ANDROID_APP_NOT_RELEASED")
        assertEquals(UpdateCheck(UpdateCheckState.FETCH_ERROR, null, FetchReason(FetchFailure.NOT_RELEASED)), check(failed))
        assertEquals(UpdateCheckState.FETCH_ERROR, check(info("version" to "2.214.0", "fetch_error" to "ANDROID_APP_FETCH_HASH"), current = "2.214.0").state)
        assertEquals("a code the app does not know is shown as it is", FetchReason(FetchFailure.OTHER, "ANDROID_APP_NEW_THING"), check(mapOf("available" to false, "fetch_error" to "ANDROID_APP_NEW_THING")).fetch)
        assertEquals("an odd code is never shown", FetchReason(FetchFailure.UNKNOWN), check(mapOf("available" to false, "fetch_error" to "connect ECONNREFUSED 1.2.3.4")).fetch)
    }

    @Test
    fun fetchErrorReasons() {
        assertEquals(FetchReason(FetchFailure.NOT_RELEASED), AppUpdate.fetchErrorReason("ANDROID_APP_NOT_RELEASED"))
        assertEquals(FetchReason(FetchFailure.HTTP, "503"), AppUpdate.fetchErrorReason("ANDROID_APP_FETCH_HTTP_503"))
        val kinds = mapOf(
            "HASH" to FetchFailure.HASH, "SIZE" to FetchFailure.SIZE, "META" to FetchFailure.META, "HOST" to FetchFailure.UNTRUSTED, "REDIRECT" to FetchFailure.UNTRUSTED,
            "TIMEOUT" to FetchFailure.TIMEOUT, "WRITE" to FetchFailure.WRITE, "REPOSITORY" to FetchFailure.REPOSITORY, "FAILED" to FetchFailure.FAILED,
        )
        for ((code, kind) in kinds) assertEquals(code, FetchReason(kind), AppUpdate.fetchErrorReason("ANDROID_APP_FETCH_$code"))
        assertEquals(FetchReason(FetchFailure.UNKNOWN), AppUpdate.fetchErrorReason(""))
        assertEquals(FetchReason(FetchFailure.UNKNOWN), AppUpdate.fetchErrorReason("x".repeat(80)))
        assertEquals(FetchReason(FetchFailure.UNKNOWN), AppUpdate.fetchErrorReason("lower case"))
    }

    @Test
    fun checkStateUnreachableAndNoApp() {
        assertEquals(UpdateCheck(UpdateCheckState.UNREACHABLE), check(null, reachable = false))
        assertEquals("an answer is ignored when the engine did not answer", UpdateCheckState.UNREACHABLE, check(info(), reachable = false).state)
        assertEquals("an engine that does not know the question", UpdateCheck(UpdateCheckState.NO_APP), check(null))
        assertEquals("no app built or fetched", UpdateCheck(UpdateCheckState.NO_APP), check(mapOf("available" to false)))
        assertEquals(UpdateCheckState.NO_APP, check(listOf(1)).state)
        assertEquals("an app without a version", UpdateCheckState.NO_APP, check(mapOf("available" to true)).state)
    }

    @Test
    fun checkStateNotInstallable() {
        assertEquals("refused before", UpdateCheck(UpdateCheckState.NOT_INSTALLABLE, "2.215.0"), check(refused = "2.215.0"))
        assertEquals("no hash", UpdateCheck(UpdateCheckState.NOT_INSTALLABLE, "2.215.0"), check(info("sha256" to null)))
        assertEquals("too large", UpdateCheckState.NOT_INSTALLABLE, check(info("size" to (AppUpdate.MAX_SIZE + 1).toDouble())).state)
    }

    @Test
    fun checkStateCarriesTheReleasePage() {
        assertEquals(releaseUrl, check(info("release_url" to releaseUrl)).releaseUrl)
        assertEquals(releaseUrl, check(info("release_url" to releaseUrl), ready = "2.215.0").releaseUrl)
        assertEquals(releaseUrl, check(mapOf("available" to false, "fetching" to true, "release_url" to releaseUrl)).releaseUrl)
        assertEquals(releaseUrl, check(mapOf("available" to false, "fetch_error" to "ANDROID_APP_NOT_RELEASED", "release_url" to releaseUrl)).releaseUrl)
        assertNull("none when the engine gave none", check().releaseUrl)
        assertNull("none when the engine did not answer", check(null, reachable = false).releaseUrl)
    }

    @Test
    fun releaseUrlIsOnlyTheEnginesGitHubReleasePage() {
        assertEquals(releaseUrl, AppUpdate.releaseUrl(mapOf("release_url" to releaseUrl)))
        // It opens in the browser, never in the web view.
        assertEquals(NavigationDecision.OPEN_EXTERNALLY, UrlPolicy.navigationDecision(releaseUrl, "https://t01.example.com", mainFrame = true, newWindow = false))
        for (bad in listOf(
            null, 5, "", "http://github.com/owner/repo/releases/tag/v2.218.1", "https://github.com.evil.com/owner/repo/releases/tag/v2.218.1",
            "https://evil.com/owner/repo/releases/tag/v2.218.1", "https://github.com/owner/repo/releases/tag/v2.218", "https://github.com/owner/repo/releases/tag/v2.218.1/",
            "https://github.com/owner/repo/releases/tag/v2.218.1?x=1", "https://github.com/../repo/releases/tag/v2.218.1", "https://github.com/owner/../releases/tag/v2.218.1",
            "https://github.com/owner/repo/releases/download/v2.218.1/t-agent.apk", "https://user@github.com/owner/repo/releases/tag/v2.218.1",
            "https://github.com/owner/repo/releases/tag/v2.218.1 ", "https://github.com/owner/repo/releases/tag/v2.218.1\n",
            "https://github.com/" + "a".repeat(300) + "/repo/releases/tag/v2.218.1",
        )) {
            assertNull(bad.toString(), AppUpdate.releaseUrl(mapOf("release_url" to bad)))
        }
        assertNull(AppUpdate.releaseUrl(null))
        assertNull(AppUpdate.releaseUrl(listOf(releaseUrl)))
        assertNull(AppUpdate.releaseUrl(mapOf("available" to false)))
    }

    @Test
    fun theSwitchDecidesWhetherAnInstallMayStartWithoutThePerson() {
        assertTrue(AppUpdate.mayInstall(byPerson = true, autoInstall = true))
        assertTrue("the person's tap always installs", AppUpdate.mayInstall(byPerson = true, autoInstall = false))
        assertTrue(AppUpdate.mayInstall(byPerson = false, autoInstall = true))
        assertFalse("the minute in the background does nothing when the switch is off", AppUpdate.mayInstall(byPerson = false, autoInstall = false))
        assertFalse(AppUpdate.waitsForPerson(needsPerson = false, autoInstall = true))
        assertTrue(AppUpdate.waitsForPerson(needsPerson = true, autoInstall = true))
        assertTrue("with the switch off the update waits for the person", AppUpdate.waitsForPerson(needsPerson = false, autoInstall = false))
    }

    @Test
    fun gestureRects() {
        assertEquals(GestureRect(346, 632, 44, 88), GestureRect.parse("346,632,44,88"))
        assertTrue(GestureRect(346, 632, 44, 88).contains(389.5f, 700f))
        assertFalse(GestureRect(346, 632, 44, 88).contains(345f, 700f))
        assertFalse(GestureRect(346, 632, 44, 88).contains(360f, 720f))
        for (bad in listOf("", "none", "1,2,3", "1,2,3,4,5", "-1,2,3,4", "1.5,2,3,4", "1,2,0,4", "1,2,3,401", " 1,2,3,4", "1,2,3,4\n", "123456,1,1,1")) {
            assertNull(bad, GestureRect.parse(bad))
        }
    }

    @Test
    fun backGuard() {
        val guard = BackGuard()
        assertFalse(guard.blocks(0))
        guard.touchDown(onHandle = true)
        assertTrue("while the finger is on the handle", guard.blocks(10))
        guard.touchUp(100)
        assertTrue(guard.blocks(100 + BackGuard.UP_MS - 1))
        assertFalse(guard.blocks(100 + BackGuard.UP_MS))

        guard.touchDown(onHandle = true)
        guard.touchCancel(1000)
        assertTrue("the system took the touch", guard.blocks(1000 + BackGuard.CANCEL_MS - 1))
        assertFalse(guard.blocks(1000 + BackGuard.CANCEL_MS))

        guard.touchDown(onHandle = true)
        guard.touchCancel(5000)
        guard.touchDown(onHandle = false)
        assertFalse("a touch elsewhere ends the guard", guard.blocks(5001))
        guard.touchCancel(5002)
        assertFalse("a touch elsewhere that the system takes is a real Back", guard.blocks(5003))
    }

    @Test
    fun gestureMessages() {
        val server = "https://t01.example.com"
        assertEquals(PageMessage.GestureArea(GestureRect(1, 2, 3, 4)), UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", true, server, server))
        assertEquals(PageMessage.GestureArea(null), UrlPolicy.pageMessage("tagentGesture", "none", true, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", false, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "1,2,3,4", true, "https://other.example.com", server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", "all", true, server, server))
        assertNull(UrlPolicy.pageMessage("tagentGesture", null, true, server, server))
    }
}
