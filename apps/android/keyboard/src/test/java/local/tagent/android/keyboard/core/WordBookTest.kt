package local.tagent.android.keyboard.core

import local.tagent.android.core.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class WordBookTest {
    private val fixture = Json.parse(File(System.getProperty("tagent.inputWords")!!).readText()) as Map<*, *>

    private fun list(value: Any?) = value as List<*>
    private fun number(value: Any?) = (value as Double).toLong()
    private fun words(value: Any?) = list(value).map { row ->
        val w = list(row)
        Word(w[0] as String, w[1] as String, number(w[2]).toInt(), number(w[3]), number(w[4]))
    }
    private fun rime(value: Any?) = list(value).map { row -> list(row).let { RimeWord(it[0] as String, it[1] as String, number(it[2]).toInt()) } }

    @Test
    fun mergeCases() {
        for (raw in list(fixture["cases"])) {
            val case = raw as Map<*, *>
            val name = case["name"] as String
            val expected = case["expect"] as Map<*, *>
            val held = rime(case["rime"])
            val ledger = WordBook.index(words(case["ledger"]))
            WordBook.observe(ledger, held, number(case["now"]), case["baseline"] as Boolean)
            WordBook.merge(ledger, words(case["incoming"]))
            assertEquals(name, words(expected["ledger"]).sortedBy { it.key }, ledger.values.sortedBy { it.key })
            val plan = list(expected["plan"]).joinToString("") { row -> list(row).let { "${it[0]}\t${it[1]}\t${number(it[2])}\n" } }
            assertEquals(name, plan, WordBook.plan(ledger, held))
            // Merging the same words again changes nothing.
            val before = ledger.toMap()
            WordBook.merge(ledger, words(case["incoming"]))
            assertEquals(name, before, ledger.toMap())
        }
    }

    @Test
    fun theFileFormat() {
        val files = fixture["files"] as Map<*, *>
        val parsed = WordBook.parse(files["file"] as String)
        assertEquals(words(files["words"]).sortedBy { it.key }, parsed.sortedBy { it.key })
        assertEquals(files["written"], WordBook.format(parsed))
        for (row in list(files["bad"])) {
            val (content, problem) = list(row)
            val got = runCatching { WordBook.parse(content as String) }.exceptionOrNull()
            assertTrue(got is WordFileError)
            assertEquals(problem, (got as WordFileError).problem.name)
        }
        // An export leaves deleted words out.
        assertEquals(1, WordBook.parse(WordBook.format(listOf(Word("a", "x", 1, 5, 0), Word("b", "y", 1, 1, 5)), onlyAlive = true)).size)
    }

    @Test
    fun librimesSnapshot() {
        val snapshot = fixture["rimeSnapshot"] as Map<*, *>
        assertEquals(rime(snapshot["words"]), WordBook.parseRime(snapshot["text"] as String))
    }
}
