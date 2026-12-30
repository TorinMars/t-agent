package local.tagent.android.keyboard.core

// The English suggestions ("English suggestions" in docs/design/input.md), without android.* (EnglishWordsTest). The words are those of rime-ice's
// en_dicts; the FrequencyWords list only orders them. Nothing typed is stored here.

class EnglishWords private constructor(private val entries: List<Entry>) {
    private class Entry(val key: String, val text: String, val rank: Int)

    /** Up to [limit] words that complete [typed], most frequent first, in the case [typed] was typed in; [typed] itself is left out. */
    fun complete(typed: String, limit: Int): List<String> {
        val prefix = key(typed)
        if (prefix.isEmpty()) return emptyList()
        var low = 0
        var high = entries.size
        while (low < high) {
            val middle = (low + high) / 2
            if (entries[middle].key < prefix) low = middle + 1 else high = middle
        }
        val found = ArrayList<Entry>()
        while (low < entries.size && entries[low].key.startsWith(prefix)) found.add(entries[low++])
        found.sortWith(ORDER)
        return found.asSequence().map { cased(it.text, typed) }.filter { it != typed }.distinct().take(limit).toList()
    }

    val size get() = entries.size

    companion object {
        // By frequency; a contraction after the word it shares its rank with; what the list lacks by length.
        private val ORDER = compareBy<Entry>({ it.rank }, { '\'' in it.text }, { it.text.length }, { it.key })

        private val WORD = Regex("[A-Za-z0-9'.+#-]*[A-Za-z][A-Za-z0-9'.+#-]*")

        private fun key(word: String) = word.filter { it.isLetterOrDigit() }.lowercase()

        private fun cased(word: String, typed: String): String = when {
            typed.length > 1 && typed.all { it.isUpperCase() } -> word.uppercase()
            typed.first().isUpperCase() -> word.replaceFirstChar { it.uppercase() }
            else -> word
        }

        /**
         * [dictionaries] are the lines of Rime dictionaries (a header up to "...", then "word<tab>code[<tab>weight]"); phrases are left out.
         * [frequency] is "word count" a line, the most frequent first. It splits contractions, hence their rank below.
         */
        fun load(dictionaries: List<Sequence<String>>, frequency: Sequence<String>): EnglishWords {
            val words = HashMap<String, String>()
            for (lines in dictionaries) {
                var body = false
                for (line in lines) {
                    if (!body) {
                        body = line.trim() == "..."
                        continue
                    }
                    if (line.startsWith("#")) continue
                    val word = line.substringBefore('\t').trim()
                    if (word.length < 2 && word != "I" && word != "a") continue
                    if (!WORD.matches(word)) continue
                    val lower = word.lowercase()
                    // Of "May" and "may" the small one is kept: the case follows the typing anyway.
                    if (lower !in words || word == lower) words[lower] = word
                }
            }
            val ranks = HashMap<String, Int>()
            frequency.forEachIndexed { rank, line -> ranks.putIfAbsent(line.substringBefore(' '), rank) }
            fun rank(lower: String): Int {
                ranks[lower]?.let { return it }
                if ('\'' !in lower) return Int.MAX_VALUE
                // "he'll" stands just after "hell", not where "he" does; "don't" has no such word and ranks with "don".
                val plain = key(lower)
                return if (plain in words) ranks[plain] ?: Int.MAX_VALUE else ranks[lower.substringBefore('\'')] ?: Int.MAX_VALUE
            }
            val entries = words.map { (lower, word) -> Entry(key(word), word, rank(lower)) }
            return EnglishWords(entries.sortedBy { it.key })
        }
    }
}
