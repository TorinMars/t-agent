package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class ClipPanelTest {
    private fun entry(id: String, at: Long, kind: String = "text", deleted: Boolean = false) =
        ClipEntry(id, kind, "x", false, "text/plain", at, "engine", "e", deleted)

    @Test
    fun onlyLiveEntriesNewestFirstAtMostTwenty() {
        val all = (1..30L).map { entry("e$it", it) } + entry("gone", 100, deleted = true) + entry("other", 101, kind = "file") + entry("picture", 50, kind = "image")
        val listed = ClipPanel.listed(all)
        assertEquals(20, listed.size)
        assertEquals("picture", listed[0].id)
        assertEquals("e30", listed[1].id)
        assertEquals(listed.sortedByDescending { it.createdAt }, listed)
    }

    @Test
    fun aRowsTextIsOneRunCutBetweenCharacters() {
        assertEquals("first second third", ClipPanel.preview("first\n\n\tsecond   third\n"))
        val long = ClipPanel.preview("\uD83D\uDE00".repeat(300))
        assertEquals("\uD83D\uDE00".repeat(ClipPanel.PREVIEW_CHARS) + "\u2026", long)
        assertEquals("\u4e2d\u6587 \u5185\u5bb9", ClipPanel.preview("\u4e2d\u6587\r\n\u5185\u5bb9"))
    }

    @Test
    fun howLongAgo() {
        val zone = TimeZone.getTimeZone("Asia/Shanghai")
        fun at(day: Int, hour: Int, minute: Int) = Calendar.getInstance(zone).apply { clear(); set(2026, Calendar.DECEMBER, day, hour, minute) }.timeInMillis
        val now = at(24, 15, 0)
        fun age(then: Long, from: Long = now) = ClipPanel.age(then, from, zone)
        assertEquals(ClipAge(ClipAge.Kind.JUST_NOW), age(now - 59_999))
        assertEquals(ClipAge(ClipAge.Kind.JUST_NOW), age(now + 5_000))
        assertEquals(ClipAge(ClipAge.Kind.MINUTES, 1), age(now - 60_000))
        assertEquals(ClipAge(ClipAge.Kind.MINUTES, 59), age(at(24, 14, 1)))
        assertEquals(ClipAge(ClipAge.Kind.HOURS, 2), age(at(24, 13, 0)))
        assertEquals(ClipAge(ClipAge.Kind.YESTERDAY), age(at(23, 23, 0)))
        assertEquals(ClipAge(ClipAge.Kind.DATE), age(at(22, 23, 0)))
        // Across midnight it is still minutes within the hour.
        assertEquals(ClipAge(ClipAge.Kind.MINUTES, 20), age(at(23, 23, 50), at(24, 0, 10)))
    }

    @Test
    fun thePanelSitsBesideTheLineInsideTheFreeBox() {
        val area = Area(0f, 24f, 360f, 752f)
        val box = ClipPanel.freeBox(area, null, 1f)
        assertEquals(Area(8f, 32f, 352f, 744f), box)
        assertEquals(320f, ClipPanel.width(area, 1f), 0f)
        assertEquals(268f, ClipPanel.width(Area(0f, 0f, 300f, 700f), 1f), 0f)
        assertEquals(box.height * 0.6f, ClipPanel.maxHeight(box), 0f)
        assertEquals(BubblePlace(12f, 300f), ClipPanel.place(LineEdge.LEFT, 400f, 320f, 200f, area, box, 1f))
        assertEquals(BubblePlace(28f, 300f), ClipPanel.place(LineEdge.RIGHT, 400f, 320f, 200f, area, box, 1f))
        assertEquals(32f, ClipPanel.place(LineEdge.LEFT, 40f, 320f, 200f, area, box, 1f).y, 0f)
        assertEquals(544f, ClipPanel.place(LineEdge.LEFT, 740f, 320f, 200f, area, box, 1f).y, 0f)
        val over = ClipPanel.freeBox(area, 450f, 1f)
        assertEquals(442f, over.bottom, 0f)
        assertTrue(ClipPanel.place(LineEdge.LEFT, 600f, 320f, 200f, area, over, 1f).y + 200f <= 442f)
    }
}
