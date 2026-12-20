package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The VPN subscription as the app edits it ("The subscription in the app" in docs/design/android-vpn.md). Made-up addresses only: a test never holds a real
// subscription.
class SubscriptionTest {
    private val made = "https://sub.example.com/api/v1/client/subscribe?token=madeup0000key4321"

    @Test
    fun addresses() {
        assertEquals("https://t.example.com/api/android-app/vpn-config", Subscription.configUrl("https://t.example.com/"))
        assertEquals("https://t.example.com/api/android-app/vpn-config/token", Subscription.tokenUrl("https://t.example.com"))
        assertEquals("https://t.example.com/api/android-app/vpn-config/refresh", Subscription.refreshUrl("https://t.example.com"))
        assertEquals("http://10.0.0.5:3000/api/android-app/vpn-profile?token=" + "a".repeat(64), Subscription.profileAddress("http://10.0.0.5:3000/", "a".repeat(64)))
    }

    @Test
    fun theCheckBeforeSaving() {
        assertEquals(Subscription.Check.Ok(made), Subscription.check("  $made "))
        assertEquals(Subscription.Check.Ok("http://10.0.0.5:8080/sub"), Subscription.check("http://10.0.0.5:8080/sub"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.EMPTY), Subscription.check("   "))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.SCHEME), Subscription.check("ftp://example.com/a"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.SCHEME), Subscription.check("javascript:alert(1)"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.NOT_URL), Subscription.check("example.com/sub"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.NOT_URL), Subscription.check("https://"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.SPACES), Subscription.check("https://a b.example/x"))
        assertEquals(Subscription.Check.Bad(Subscription.Problem.TOO_LONG), Subscription.check("https://example.com/" + "a".repeat(Subscription.MAX_CHARS)))
    }

    @Test
    fun theMaskShowsTheHostAndTheLastFourOnly() {
        val masked = Subscription.mask(made)
        assertEquals("https://sub.example.com/••••••••4321", masked)
        assertFalse(masked.contains("madeup"))
        assertFalse(masked.contains("token"))
        assertEquals("http://10.0.0.5:8080/\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022/sub", Subscription.mask("http://10.0.0.5:8080/sub"))
        assertTrue(Subscription.mask("http://10.0.0.5:8080/sub").startsWith("http://10.0.0.5:8080/"))
        val withUser = Subscription.mask("https://user:secretpass@sub.example.com/path/madeup9999")
        assertFalse("a user name is never shown", withUser.contains("user") || withUser.contains("secretpass"))
        assertTrue(withUser.startsWith("https://sub.example.com/"))
        assertEquals("", Subscription.mask(""))
        assertEquals("a short address keeps no tail", "••••••••", Subscription.mask("not a url"))
    }

    @Test
    fun theEnginesAnswer() {
        val text = """{"has_subscription":true,"subscription_hint":"https://sub.example.com/…4321","subscription_url":"$made","update_hours":12,
            "apps":{"mode":"all","count":0},"profile":{"updated_at":1765000000000,"proxies":2,"groups":["Proxy","Auto"],"error":null},
            "token":{"has_token":true,"created_at":1765000001000}}"""
        val view = Subscription.parseView(text)!!
        assertTrue(view.hasSubscription)
        assertEquals(made, view.url)
        assertEquals(12, view.updateHours)
        assertEquals(1765000000000L, view.updatedAtMs)
        assertEquals(2, view.proxies)
        assertEquals(2, view.groups)
        assertNull(view.error)
        assertTrue(view.tokenMade)
        assertEquals(1765000001000L, view.tokenCreatedMs)
        val none = Subscription.parseView("""{"has_subscription":false,"subscription_hint":"","update_hours":7,"profile":{"updated_at":null,"proxies":0,"groups":[],"error":"The subscription address answered with status 500"},"token":{"has_token":false,"created_at":null}}""")!!
        assertEquals("", none.url)
        assertEquals("an interval the app does not know is the default", 1, none.updateHours)
        assertEquals("the default is one of the choices", true, Subscription.DEFAULT_HOURS in Subscription.HOURS)
        assertEquals("the choices of the engine, manual last", listOf(1, 6, 12, 24, 48, 0), Subscription.HOURS)
        assertEquals("a 1-hour answer is understood", 1, Subscription.parseView("""{"has_subscription":true,"update_hours":1}""")!!.updateHours)
        assertNull(none.updatedAtMs)
        assertEquals("The subscription address answered with status 500", none.error)
        assertNull(Subscription.parseView("""{"error":"APP_MAIN_ENGINE_ONLY"}"""))
        assertNull(Subscription.parseView("<html>"))
    }

    @Test
    fun theChangesOfTheContentAreReadAsCountsOnly() {
        val text = """{"has_subscription":true,"update_hours":1,"profile":{"updated_at":1,"proxies":2,"groups":["A"],"error":null,"changes":[
            {"at":1765000000000,"sections":["proxies","proxy-groups"],"counts":{"proxies":[2,2],"proxy-groups":[1,1]},
             "proxies":{"added":0,"removed":0,"changed":0,"renamed":2,"names_only":true,"reordered":false,"fields":{}}},
            {"at":1765003600000,"sections":["rules","other"],"counts":{"rules":[3,2]}},
            {"at":1765007200000,"sections":["proxies"],"proxies":{"added":1,"removed":2,"changed":3,"renamed":0,"names_only":false,"reordered":false,"fields":{"server":3}},"quiet":true},
            {"sections":["rules"]}, "text", null]}}"""
        val view = Subscription.parseView(text)!!
        assertEquals("the entries without a time or a shape are dropped", 3, view.changes.size)
        assertEquals(listOf("proxies", "proxy-groups"), view.changes[0].sections)
        assertEquals(Subscription.ProxyChange(0, 0, 0, 2, namesOnly = true, reordered = false), view.changes[0].proxies)
        assertEquals("only the engine's quiet mark counts", listOf(false, false, true), view.changes.map { it.quiet })
        assertEquals("a section the app does not know is dropped", listOf("rules"), view.changes[1].sections)
        assertNull(view.changes[1].proxies)
        assertEquals(Subscription.ProxyChange(1, 2, 3, 0, namesOnly = false, reordered = false), view.changes[2].proxies)
        assertEquals(1765007200000L, view.changes[2].atMs)
        assertEquals("an older engine keeps none", emptyList<Subscription.Change>(), Subscription.parseView("""{"has_subscription":true,"profile":{"updated_at":1,"proxies":2,"groups":[],"error":null}}""")!!.changes)
        val many = (1..25).joinToString(",") { """{"at":$it,"sections":["rules"]}""" }
        assertEquals(Subscription.MAX_CHANGES, Subscription.parseView("""{"has_subscription":true,"profile":{"changes":[$many]}}""")!!.changes.size)
    }

    @Test
    fun bodiesTokensAndRefusals() {
        assertEquals("""{"subscription_url":"https://a.example/x","update_hours":6}""", Subscription.saveBody("https://a.example/x", 6))
        assertEquals("""{"update_hours":0}""", Subscription.saveBody(null, 0))
        assertEquals("""{"subscription_url":""}""", Subscription.saveBody("", null))
        assertEquals("b".repeat(64), Subscription.tokenOf("""{"token":"${"b".repeat(64)}","created_at":1}"""))
        assertNull(Subscription.tokenOf("""{"token":"short"}"""))
        assertEquals("Only http and https addresses are allowed", Subscription.errorMessage("""{"error":"VPN_URL_INVALID","message":"Only http and https addresses are allowed"}"""))
        assertNull(Subscription.errorMessage("""{"error":"X"}"""))
        assertNull(Subscription.errorMessage("not json"))
        assertEquals(listOf(1, 6, 12, 24, 48, 0), Subscription.HOURS)
    }
}
