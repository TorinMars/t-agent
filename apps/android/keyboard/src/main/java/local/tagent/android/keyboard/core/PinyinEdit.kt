package local.tagent.android.keyboard.core

/**
 * One letter of the pinyin being put right ("Editing the pinyin" in docs/design/input.md). [input] is the engine's raw keys; those before [start] are
 * already chosen as characters and stay. [at] is the selected letter, or, with [caret], the place where the next one goes in.
 */
data class PinyinEdit(val input: String, val start: Int, val at: Int, val caret: Boolean = false)

/** Whether a character of the pinyin line stands for one typed key. The line's spaces do not; a chosen Chinese character does not. */
fun pinyinKey(shown: Char): Boolean = shown in 'a'..'z' || shown in 'A'..'Z' || shown == '\u00fc' || shown == '\''

/** Where in [input] the letters begin that are not chosen yet: counted from the end of the line, which shows chosen characters in front of them. */
fun editableStart(line: String, input: String): Int {
    val letters = line.takeLastWhile { pinyinKey(it) || it == ' ' }.count(::pinyinKey)
    return maxOf(0, input.length - letters)
}
