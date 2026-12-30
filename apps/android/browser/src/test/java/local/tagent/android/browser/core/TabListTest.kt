package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TabListTest {
    @Test fun closingGoesToTheOpenerThenTheNeighbour() {
        val list = TabList()
        val a = list.add("https://a.example/")
        val b = list.add("https://b.example/")
        val child = list.add("https://c.example/", openerId = a.id)
        assertEquals(listOf(a.id, child.id, b.id), list.tabs.map { it.id })
        list.close(child.id)
        assertEquals(a.id, list.currentId)
        list.close(a.id)
        assertEquals(b.id, list.currentId)
        list.close(b.id)
        assertNull(list.current)
    }

    @Test fun privateTabsAreNeverRemembered() {
        val list = TabList()
        val open = list.add("https://a.example/")
        val secret = list.add("https://secret.example/", private = true)
        assertEquals(false, list.toJson().contains("secret"))
        list.close(secret.id)
        assertEquals(open.id, list.currentId)
        assertEquals(emptyList<TabInfo>(), list.recentlyClosed)
    }

    @Test fun theSessionComesBack() {
        val list = TabList()
        list.add("https://a.example/").title = "A"
        val b = list.add("https://b.example/").also { it.desktop = true }
        list.add(ABOUT_BLANK)
        list.select(b.id)
        val again = TabList().apply { restore(list.toJson()) }
        assertEquals(listOf("https://a.example/", "https://b.example/", ABOUT_BLANK), again.tabs.map { it.url })
        assertEquals("https://b.example/", again.current!!.url)
        assertEquals(true, again.current!!.desktop)
    }

    @Test fun aDamagedSessionIsLeftOut() {
        val list = TabList().apply { restore("not json") }
        assertEquals(0, list.tabs.size)
        list.restore("""{"tabs":[{"url":"javascript:alert(1)"},{"url":"https://a.example/"}],"current":0}""")
        assertEquals(listOf("https://a.example/"), list.tabs.map { it.url })
        assertEquals("https://a.example/", list.current!!.url)
    }

    @Test fun aClosedTabCanBeOpenedAgain() {
        val list = TabList()
        val a = list.add("https://a.example/").also { it.title = "A" }
        list.add(ABOUT_BLANK)
        list.close(a.id)
        val closed = list.recentlyClosed.single()
        assertEquals("A", list.reopen(closed)!!.title)
        assertEquals(0, list.recentlyClosed.size)
    }
}
