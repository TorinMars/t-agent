package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SubscriptionsTest {
    private val old = """{"has_subscription":true,"subscription_url":"https://old.example.test/s?k=1","subscription_hint":"https://old.example.test/…k=1",""" +
        """"update_hours":6,"profile":{"updated_at":5,"proxies":3,"groups":["a"],"error":null},"token":{"has_token":false}}"""

    private fun entry(id: String, name: String, inUse: Boolean = false, hasUrl: Boolean = true, at: String = "7", error: String = "null") =
        """{"id":"$id","name":"$name","has_url":$hasUrl,"hint":"https://$id.example.test/…1111","update_hours":1,"in_use":$inUse,"profile":{"updated_at":$at,"proxies":66,"groups":2,"error":$error}}"""

    private fun view(entries: List<String>, inUse: String = "default", missing: Boolean = false, max: Int = 20): Subscription.View {
        val text = """{"has_subscription":true,"subscription_url":"","profile":{},"token":{},"subscriptions":[${entries.joinToString(",")}],""" +
            """"app_subscription":"$inUse","app_subscription_missing":$missing,"max":$max,"app_changes":[{"at":3,"sections":["rules"]}]}"""
        return Subscription.parseView(text)!!
    }

    @Test
    fun theRowsOfAnEngineWithSeveral() {
        val screen = Subscriptions.screen(view(listOf(entry("default", "Default"), entry("work1", "Work", inUse = true), entry("bad1", "Broken", error = "\"down\""), entry("new1", "New", at = "null")), inUse = "work1"))
        assertEquals(listOf("default", "work1", "bad1", "new1"), screen.rows.map { it.id })
        assertNull("the screen names the default itself", screen.rows[0].name)
        assertEquals("Work", screen.rows[1].name)
        assertEquals(listOf(false, true, false, false), screen.rows.map { it.inUse })
        assertEquals(Subscriptions.State.Fetched(66, 7), screen.rows[1].state)
        assertEquals(Subscriptions.State.Failed("down"), screen.rows[2].state)
        assertEquals(Subscriptions.State.NeverFetched, screen.rows[3].state)
        assertTrue(screen.canAdd)
        assertFalse(screen.missing)
        assertEquals(1, screen.changes.size)
        assertTrue(screen.rows.all { it.actions == listOf(Subscriptions.Action.EDIT, Subscriptions.Action.UPDATE, Subscriptions.Action.DELETE) })
        assertEquals(Subscriptions.Removal.IN_USE, Subscriptions.removal(screen.rows[1]))
        assertEquals(Subscriptions.Removal.OTHER, Subscriptions.removal(screen.rows[2]))
        assertEquals(Subscriptions.Removal.DEFAULT_ADDRESS, Subscriptions.removal(screen.rows[0]))
        assertFalse(Subscriptions.choosable(screen.rows[1], screen.missing))
        assertTrue(Subscriptions.choosable(screen.rows[0], screen.missing))
    }

    @Test
    fun aDefaultWithoutAnAddressOnlyEdits() {
        val row = Subscriptions.screen(view(listOf(entry("default", "Default", inUse = true, hasUrl = false, at = "null")))).rows[0]
        assertEquals(Subscriptions.State.NoAddress, row.state)
        assertEquals(listOf(Subscriptions.Action.EDIT), row.actions)
    }

    @Test
    fun aChosenOneThatIsGone() {
        val screen = Subscriptions.screen(view(listOf(entry("default", "Default", inUse = true)), missing = true))
        assertTrue(screen.missing)
        assertTrue("tapping Default keeps it and ends the line", Subscriptions.choosable(screen.rows[0], screen.missing))
    }

    @Test
    fun anOlderEngineShowsItsOneSubscription() {
        val screen = Subscriptions.screen(Subscription.parseView(old)!!)
        assertEquals(1, screen.rows.size)
        val row = screen.rows[0]
        assertEquals(Subscriptions.DEFAULT_ID, row.id)
        assertTrue(row.inUse)
        assertFalse(row.canChoose)
        assertEquals(Subscriptions.State.Fetched(3, 5), row.state)
        assertFalse(screen.canAdd)
        assertFalse(screen.missing)
        assertFalse(Subscriptions.choosable(row, false))
    }

    @Test
    fun badEntriesAreDroppedAndAnUnknownChoiceIsTheDefault() {
        val screen = Subscriptions.screen(view(listOf(entry("default", "Default"), entry("../x", "x"), "5"), inUse = "ghost"))
        assertEquals(listOf("default"), screen.rows.map { it.id })
        assertTrue(screen.rows[0].inUse)
    }

    @Test
    fun theNameCheckIsTheEngines() {
        assertEquals(Subscriptions.NameProblem.EMPTY, Subscriptions.checkName("  "))
        assertEquals(Subscriptions.NameProblem.TOO_LONG, Subscriptions.checkName("x".repeat(61)))
        assertEquals(Subscriptions.NameProblem.INVALID, Subscriptions.checkName("a\u0007b"))
        assertNull(Subscriptions.checkName("x".repeat(60)))
        assertEquals("a b c", Subscriptions.cleanName(" a\nb  c "))
    }

    @Test
    fun theCalls() {
        val base = "http://10.0.2.2:3000/"
        assertEquals("http://10.0.2.2:3000/api/android-app/vpn-config/subscriptions", Subscriptions.listUrl(base))
        assertEquals("http://10.0.2.2:3000/api/android-app/vpn-config/subscriptions/ab12", Subscriptions.entryUrl(base, "ab12"))
        assertEquals("http://10.0.2.2:3000/api/android-app/vpn-config/subscriptions/ab12/refresh", Subscriptions.refreshUrl(base, "ab12"))
        assertEquals("http://10.0.2.2:3000/api/android-app/vpn-config/use", Subscriptions.useUrl(base))
        assertEquals("""{"id":"ab12"}""", Subscriptions.useBody("ab12"))
        assertEquals("""{"name":"Work","url":"https://w.example.test/s"}""", Subscriptions.addBody(" Work ", "https://w.example.test/s", null).replace("\\/", "/"))
        assertEquals("""{"update_hours":6}""", Subscriptions.editBody(null, null, 6))
        assertEquals("https://w.example.test/s", Subscriptions.urlOf("""{"id":"ab12","url":"https://w.example.test/s"}"""))
        assertTrue(Subscriptions.aboutName("""{"error":"VPN_SUBSCRIPTION_NAME_INVALID","message":"x"}"""))
        assertFalse(Subscriptions.aboutName("""{"error":"VPN_URL_INVALID"}"""))
    }

    @Test
    fun theHeaderOfAProfile() {
        assertEquals("ab12", Subscriptions.idOfHeader("ab12"))
        assertEquals("default", Subscriptions.idOfHeader(null))
        assertEquals("default", Subscriptions.idOfHeader("../x"))
    }

    @Test
    fun whatTheCoresFolderKeeps() {
        for (name in listOf("cache.db", "engine", "Country.mmdb", "GeoSite.dat")) assertTrue(name, Subscriptions.keptInHome(name))
        for (name in listOf("proxies", "rules", "set.yaml")) assertFalse(name, Subscriptions.keptInHome(name))
    }

    private fun group(name: String, type: String, now: String, vararg proxies: String) = MihomoApi.Group(name, type, now, proxies.map { MihomoApi.Proxy(it, "Shadowsocks", null) })

    @Test
    fun choicesDoNotCarryFromOneSubscriptionToAnother() {
        val groups = listOf(group("Proxy", "Selector", "HK", "JP", "HK"), group("Media", "Selector", "US", "US", "SG"), group("Auto", "URLTest", "HK", "JP", "HK"))
        // Nothing saved: the group of the same name goes to the first member, not to what was chosen elsewhere.
        assertEquals(mapOf("Proxy" to "JP"), Subscriptions.picksAfterSwitch(emptyMap(), groups))
        // What the person chose in this subscription comes back; a pick that is no longer a member is left out.
        assertEquals(mapOf("Media" to "SG"), Subscriptions.picksAfterSwitch(mapOf("Proxy" to "HK", "Media" to "SG", "Gone" to "x"), groups))
        assertEquals(mapOf("Proxy" to "HK", "Media" to "US"), Subscriptions.picksOf(groups))
        val saved = mapOf("default" to mapOf("Proxy" to "HK"))
        assertEquals(saved, Subscriptions.decodePicks(Subscriptions.encodePicks(saved)))
        assertEquals(emptyMap<String, Map<String, String>>(), Subscriptions.decodePicks("nonsense"))
    }
}
