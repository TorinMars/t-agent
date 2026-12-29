package local.tagent.android.keyboard.core

/** A key of the keyboard. [weight] is its share of the row's width. */
sealed class Key(val weight: Float) {
    class Letter(val letter: Char) : Key(1f)
    class Symbol(val text: String, weight: Float = 1f) : Key(weight)
    class Space(weight: Float) : Key(weight)
    class Action(val kind: Kind, weight: Float) : Key(weight)
    class Gap(weight: Float) : Key(weight)

    enum class Kind { SHIFT, DELETE, ENTER, SYMBOLS, MORE, LANGUAGE, MIC }
}

/** The rows of each page, as on the approved screens. */
fun rows(page: Page, pinyin: Boolean): List<List<Key>> {
    val bottom = listOf(
        Key.Action(Key.Kind.SYMBOLS, 1.4f),
        Key.Action(Key.Kind.LANGUAGE, 1.3f),
        Key.Action(Key.Kind.MIC, 1.2f),
        Key.Space(3.6f),
        Key.Symbol(if (pinyin) "\u3002" else "."),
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
