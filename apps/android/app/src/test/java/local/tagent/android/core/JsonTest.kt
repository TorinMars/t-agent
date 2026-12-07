package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class JsonTest {
    @Test
    fun parsesEveryKindOfValue() {
        val value = Json.parse("""{"a":1,"b":[true,false,null],"c":"x\ny","d":-2.5e1,"e":{}}""") as Map<*, *>
        assertEquals(1.0, value["a"])
        assertEquals(listOf(true, false, null), value["b"])
        assertEquals("x\ny", value["c"])
        assertEquals(-25.0, value["d"])
        assertEquals(emptyMap<String, Any?>(), value["e"])
    }

    @Test
    fun parsesUnicodeEscapes() {
        assertEquals("A\u00E9", Json.parse("\"\\u0041\\u00e9\""))
        assertEquals("\uD83D\uDE00", Json.parse("\"\\ud83d\\ude00\""))
    }

    @Test
    fun refusesWhatIsNotJson() {
        val bad = listOf("", "{", "[1,]", "{\"a\":}", "{a:1}", "'x'", "01", "1.", "-", "nul", "tru", "\"abc", "\"a\\x\"", "{\"a\":1}x", "[1 2]", "\"\\u12\"", "\"a\nb\"", "{\"a\" 1}")
        for (text in bad) {
            try {
                Json.parse(text)
                fail("should refuse: $text")
            } catch (e: JsonException) {
                // expected
            }
        }
    }

    @Test
    fun refusesDeepNesting() {
        try {
            Json.parse("[".repeat(100) + "]".repeat(100))
            fail("too deep")
        } catch (e: JsonException) {
            assertTrue(true)
        }
    }

    @Test
    fun writesAndReadsBack() {
        val value = linkedMapOf("name" to "T\"01\n", "n" to 3, "list" to listOf("a", 1.5, true, null), "map" to linkedMapOf("k" to "v"))
        val text = Json.write(value)
        assertEquals("""{"name":"T\"01\n","n":3,"list":["a",1.5,true,null],"map":{"k":"v"}}""", text)
        val back = Json.parse(text) as Map<*, *>
        assertEquals("T\"01\n", back["name"])
        assertEquals(3.0, back["n"])
    }

    @Test
    fun writesControlCharactersEscaped() {
        assertEquals("\"\\u0001\"", Json.write("\u0001"))
        assertNull(Json.parse("null"))
    }
}
