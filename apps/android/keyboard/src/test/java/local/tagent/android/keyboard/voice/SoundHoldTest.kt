package local.tagent.android.keyboard.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class SoundHoldTest {
    private class Port(var granted: Boolean = true) : FocusPort {
        val calls = ArrayList<String>()
        override fun request(): Boolean { calls.add("request"); return granted }
        override fun abandon() { calls.add("abandon") }
    }

    @Test
    fun `takes once and gives back once`() {
        val port = Port()
        val hold = SoundHold(port)
        hold.give()
        assertEquals(emptyList<String>(), port.calls)
        hold.take()
        hold.take()
        hold.give()
        hold.give()
        assertEquals(listOf("request", "abandon"), port.calls)
    }

    @Test
    fun `a refused request is not given back and is asked again`() {
        val port = Port(granted = false)
        val hold = SoundHold(port)
        hold.take()
        hold.give()
        port.granted = true
        hold.take()
        hold.give()
        assertEquals(listOf("request", "request", "abandon"), port.calls)
    }
}
