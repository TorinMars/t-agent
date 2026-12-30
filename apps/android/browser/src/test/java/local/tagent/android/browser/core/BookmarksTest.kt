package local.tagent.android.browser.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BookmarksTest {
    private var time = 1000L
    private var id = 0
    private val saved = mutableMapOf<String, Bookmark>()
    private fun tree(loaded: List<Bookmark> = emptyList()) = Bookmarks(loaded, { saved[it.id] = it.copy() }, { time++ }, { "bk_${++id}" })

    @Test fun recordsAreThoseOfTheDesktop() {
        val marks = tree()
        val first = marks.add("A", "https://a.example/")!!
        val second = marks.add("", "https://b.example/")!!
        assertEquals(1024.0, first.position, 0.0)
        assertEquals(2048.0, second.position, 0.0)
        assertEquals("https://b.example/", second.title)
        assertEquals(BAR, first.parentId)
        assertEquals(first.addedAt, first.updatedAt)
    }

    @Test fun onlyWebAddressesAndFolders() {
        val marks = tree()
        assertNull(marks.add("x", "javascript:alert(1)"))
        assertNull(marks.add("x", "https://a.example/", "no-such-folder"))
    }

    @Test fun aFolderCannotGoIntoItself() {
        val marks = tree()
        val outer = marks.addFolder("outer")!!
        val inner = marks.addFolder("inner", outer.id)!!
        assertFalse(marks.update(outer.id, "outer", "", inner.id))
        assertTrue(marks.update(inner.id, "moved", "", OTHER))
        assertEquals(OTHER, marks.get(inner.id)!!.parentId)
    }

    @Test fun deletionKeepsTombstonesAndUndoBringsTheTreeBack() {
        val marks = tree()
        val folder = marks.addFolder("f")!!
        val mark = marks.add("m", "https://a.example/", folder.id)!!
        val removed = marks.delete(folder.id)
        assertNull(marks.get(mark.id))
        assertTrue(saved[mark.id]!!.deleted)
        assertTrue(saved[mark.id]!!.updatedAt > mark.addedAt)
        marks.restore(removed)
        assertNotNull(marks.get(mark.id))
        assertEquals(1, marks.countBelow(BAR))
        assertEquals(listOf(folder.id), marks.children(BAR).map { it.id })
    }

    @Test fun aChangeIsAlwaysNewerThanWhatItChanged() {
        val marks = tree()
        val mark = marks.add("m", "https://a.example/")!!
        time = 0 // the clock went back
        assertTrue(marks.update(mark.id, "n", "https://a.example/", BAR))
        assertEquals(mark.addedAt + 1, saved[mark.id]!!.updatedAt)
    }

    @Test fun aLoadedTreeFindsByAddressAndText() {
        val first = tree()
        first.add("Bread", "https://food.example/bread")
        val marks = tree(saved.values.toList())
        assertNotNull(marks.forUrl("https://food.example/bread"))
        assertEquals(1, marks.search("brea", 10).size)
        assertEquals(listOf(BAR, OTHER), marks.folders().map { it.first })
    }
}
