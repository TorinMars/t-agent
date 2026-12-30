package local.tagent.android.keyboard.core

// The learned words as a file and how two sets of them become one ("Learned words" in docs/design/input.md). The Mac has the same rules (WordBook.swift);
// both replay test-support/input-words.json. No android.* import.

/** One word. [used] and [removed] are times in seconds; the word is there while [used] is later than [removed]. */
data class Word(val code: String, val text: String, val count: Int, val used: Long, val removed: Long) {
    val alive get() = used > removed
    val key get() = code + "\t" + text
}

/** One line of librime's snapshot: a negative [commits] marks a deleted word. */
data class RimeWord(val code: String, val text: String, val commits: Int)

enum class WordFileProblem { NOT_A_WORD_FILE, NEWER, TOO_LARGE }

class WordFileError(val problem: WordFileProblem) : Exception(problem.name)

object WordBook {
    const val MAX_BYTES = 8 * 1024 * 1024
    private const val TITLE = "# T-Input learned words"
    private const val FORMAT = "#@format\tt-input-words"
    private const val VERSION = "#@version\t"
    private const val HEADER = "$TITLE\n$FORMAT\n${VERSION}1\n"
    private const val MAX_TEXT = 200
    private const val MAX_CODE = 400

    /** The words of a file or snapshot; lines that are no word are skipped. */
    fun parse(content: String): List<Word> {
        if (content.toByteArray(Charsets.UTF_8).size > MAX_BYTES) throw WordFileError(WordFileProblem.TOO_LARGE)
        val lines = content.removePrefix("\uFEFF").split('\n').map { it.removeSuffix("\r") }
        if (lines.size < 3 || lines[0] != TITLE || lines[1] != FORMAT || !lines[2].startsWith(VERSION)) throw WordFileError(WordFileProblem.NOT_A_WORD_FILE)
        if (lines[2] != VERSION + "1") throw WordFileError(WordFileProblem.NEWER)
        return lines.drop(3).mapNotNull { line ->
            val parts = line.split('\t')
            if (line.startsWith("#") || parts.size != 5) return@mapNotNull null
            val (code, text) = parts
            val count = parts[2].toIntOrNull()
            val used = parts[3].toLongOrNull()
            val removed = parts[4].toLongOrNull()
            if (code.isBlank() || text.isEmpty() || code.length > MAX_CODE || text.length > MAX_TEXT) return@mapNotNull null
            if (count == null || used == null || removed == null || count < 1 || used < 0 || removed < 0) return@mapNotNull null
            Word(code, text, count, used, removed)
        }
    }

    /** The file of [words]; with [onlyAlive] the deleted ones are left out (an export). */
    fun format(words: Collection<Word>, onlyAlive: Boolean = false): String = buildString {
        append(HEADER)
        words.filter { !onlyAlive || it.alive }.sortedWith(compareBy({ it.code }, { it.text })).forEach {
            append(it.code).append('\t').append(it.text).append('\t').append(it.count).append('\t').append(it.used).append('\t').append(it.removed).append('\n')
        }
    }

    /** librime's snapshot: "code <Tab> word <Tab> c=N d=N t=N". */
    fun parseRime(content: String): List<RimeWord> = content.split('\n').mapNotNull { line ->
        val parts = line.removeSuffix("\r").split('\t')
        if (line.startsWith("#") || parts.size < 3) return@mapNotNull null
        val commits = parts[2].split(' ').firstOrNull { it.startsWith("c=") }?.substring(2)?.toIntOrNull() ?: return@mapNotNull null
        val code = parts[0].trim()
        if (code.isEmpty() || parts[1].isEmpty()) null else RimeWord(code, parts[1], commits)
    }

    fun index(words: Collection<Word>): LinkedHashMap<String, Word> = LinkedHashMap<String, Word>().also { map -> words.forEach { add(map, it) } }

    private fun add(map: MutableMap<String, Word>, word: Word) {
        val old = map[word.key]
        map[word.key] = if (old == null) word else old.copy(count = maxOf(old.count, word.count), used = maxOf(old.used, word.used), removed = maxOf(old.removed, word.removed))
    }

    /** Brings [ledger] up to what librime now holds. [baseline]: there was no record yet, so nothing says when these words were used. */
    fun observe(ledger: MutableMap<String, Word>, rime: List<RimeWord>, now: Long, baseline: Boolean) {
        for (found in rime) {
            if (found.commits == 0) continue
            val key = found.code + "\t" + found.text
            val old = ledger[key]
            val count = Math.abs(found.commits)
            if (found.commits > 0) {
                if (old == null) ledger[key] = Word(found.code, found.text, count, if (baseline) 1 else now, 0)
                else if (count > old.count) ledger[key] = old.copy(count = count, used = if (old.alive) maxOf(now, old.used) else maxOf(now, old.removed + 1))
            } else if (old == null) {
                ledger[key] = Word(found.code, found.text, count, 0, if (baseline) 1 else now)
            } else if (old.alive) {
                ledger[key] = old.copy(count = maxOf(old.count, count), removed = maxOf(now, old.used))
            }
        }
    }

    /** The larger count and the later times of each word: nothing is lost, the order does not matter, and twice changes nothing. */
    fun merge(ledger: MutableMap<String, Word>, incoming: Collection<Word>) = incoming.forEach { add(ledger, it) }

    /** What librime must be told so that it holds what [ledger] says: "word <Tab> code <Tab> count" lines, a negative count deleting the word. */
    fun plan(ledger: Map<String, Word>, rime: List<RimeWord>): String {
        val held = rime.associate { (it.code + "\t" + it.text) to it.commits }
        return buildString {
            for (word in ledger.values.sortedWith(compareBy({ it.code }, { it.text }))) {
                val commits = held[word.key]
                val write = if (word.alive) commits == null || commits < word.count else commits != null && commits > 0
                if (write) append(word.text).append('\t').append(word.code).append('\t').append(if (word.alive) word.count else -word.count).append('\n')
            }
        }
    }
}
