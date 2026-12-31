package local.tagent.android.keyboard.core

import org.junit.Assert.assertEquals
import org.junit.Test

class PinyinEditTest {
    @Test
    fun theEditableKeysAreCountedFromTheEndOfTheLine() {
        assertEquals(0, editableStart("ni hao", "nihao"))
        assertEquals(2, editableStart("\u4f60 hao", "nihao"))
        assertEquals(2, editableStart("\u4f60hao", "nihao"))
        // The line shows v as u with two dots; a typed syllable break is a key, the line's own spaces are not.
        assertEquals(0, editableStart("n\u00fc xi' an", "nvxi'an"))
    }
}
