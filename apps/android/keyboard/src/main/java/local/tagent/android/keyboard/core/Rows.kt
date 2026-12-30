package local.tagent.android.keyboard.core

/** A key of the keyboard. [weight] is its share of the row's width. */
sealed class Key(val weight: Float) {
    class Letter(val letter: Char) : Key(1f)
    /** [fn]: drawn like the function keys. */
    class Symbol(val text: String, weight: Float = 1f, val fn: Boolean = false) : Key(weight)
    class Space(weight: Float) : Key(weight)
    class Action(val kind: Kind, weight: Float) : Key(weight)
    class Gap(weight: Float) : Key(weight)

    enum class Kind { SHIFT, DELETE, ENTER, SYMBOLS, MORE, LANGUAGE }
}

// What a swipe up on a letter types ("Swipe up for symbols" in docs/design/input.md).
private val SWIPE = ("qwertyuiop".zip("1234567890") + "asdfghjkl".zip("@#\$_&-+()") + "zxcvbnm".zip("*\"':;!?")).toMap()

// The full-width forms of Chinese mode, as on its symbols pages; quotes open and close in turn.
private val FULL_WIDTH = mapOf('(' to "\uff08", ')' to "\uff09", ':' to "\uff1a", ';' to "\uff1b", '!' to "\uff01", '?' to "\uff1f")

/** The text a swipe up on [letter] types. [closeDouble] and [closeSingle]: the next Chinese quote of that kind is the closing one. */
fun swipeSymbol(letter: Char, pinyin: Boolean, closeDouble: Boolean = false, closeSingle: Boolean = false): String {
    val symbol = SWIPE.getValue(letter)
    if (!pinyin) return symbol.toString()
    return when (symbol) {
        '"' -> if (closeDouble) "\u201d" else "\u201c"
        '\'' -> if (closeSingle) "\u2019" else "\u2018"
        else -> FULL_WIDTH[symbol] ?: symbol.toString()
    }
}

/** A finger that has moved [upDp] up and [sideDp] sideways since it went down is swiping up, not tapping. */
fun swipedUp(sideDp: Float, upDp: Float): Boolean = upDp >= SWIPE_UP_DP && upDp > kotlin.math.abs(sideDp)

private const val SWIPE_UP_DP = 18f

/** The rows of each page, as on the approved screens. */
fun rows(page: Page, pinyin: Boolean): List<List<Key>> {
    val bottom = listOf(
        Key.Action(Key.Kind.SYMBOLS, 1.3f),
        Key.Action(Key.Kind.LANGUAGE, 1.2f),
        Key.Symbol(if (pinyin) "\uff0c" else ",", fn = true),
        // Held, it speaks ([SpacePress]).
        Key.Space(4f),
        Key.Symbol(if (pinyin) "\u3002" else ".", fn = true),
        Key.Action(Key.Kind.ENTER, 1.5f),
    )
    val delete = Key.Action(Key.Kind.DELETE, 1.5f)
    fun letters(text: String) = text.map { Key.Letter(it) }
    fun symbols(text: String) = text.map { Key.Symbol(it.toString()) }
    if (page == Page.LETTERS) {
        return listOf(
            letters("qwertyuiop"),
            listOf<Key>(Key.Gap(0.5f)) + letters("asdfghjkl") + Key.Gap(0.5f),
            listOf<Key>(Key.Action(Key.Kind.SHIFT, 1.5f)) + letters("zxcvbnm") + delete,
            bottom,
        )
    }
    val text = if (page == Page.NUMBERS) {
        listOf("1234567890", if (pinyin) "-/\uff1a\uff1b\uff08\uff09¥&@\"" else "-/:;()$&@\"", if (pinyin) "\u3002\uff0c\u3001\uff1f\uff01…·" else ".,?!'_~")
    } else {
        listOf("[]{}#%^*+=", if (pinyin) "\u300a\u300b\u3010\u3011\u300c\u300d—\uff5e·€" else "_\\|~<>€£¥•", if (pinyin) "“”‘’\u3008\u3009\uff05" else "`^°±×÷§")
    }
    return listOf(
        symbols(text[0]),
        symbols(text[1]),
        listOf<Key>(Key.Action(Key.Kind.MORE, 1.5f)) + symbols(text[2]) + delete,
        bottom,
    )
}

/**
 * Puts the candidate grid into rows of [columns] cells: each word takes as many cells as [span] says, in order, and starts a new row when it does
 * not fit. Returns the rows as lists of index to cells taken.
 */
fun packGrid(words: List<String>, columns: Int, span: (String) -> Int): List<List<Pair<Int, Int>>> {
    val rows = mutableListOf<MutableList<Pair<Int, Int>>>()
    var free = 0
    words.forEachIndexed { index, word ->
        val cells = span(word).coerceIn(1, columns)
        if (cells > free) {
            rows.add(mutableListOf())
            free = columns
        }
        rows.last().add(index to cells)
        free -= cells
    }
    return rows
}
