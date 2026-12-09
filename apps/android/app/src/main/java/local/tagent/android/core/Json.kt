package local.tagent.android.core

// A small JSON reader and writer, so that the pure logic runs in unit tests without Android (org.json is a stub there).
// Values are: null, Boolean, Double (every JSON number), String, List<Any?> and Map<String, Any?>.

class JsonException(message: String) : Exception(message)

object Json {
    private const val MAX_DEPTH = 32

    /** Parses one JSON value; throws [JsonException] on anything that is not valid JSON, or has text after the value. */
    fun parse(text: String): Any? {
        val reader = Reader(text)
        reader.skipSpace()
        val value = reader.value(0)
        reader.skipSpace()
        if (!reader.atEnd()) throw JsonException("Unexpected text after the value")
        return value
    }

    /** The value as JSON text (map keys keep their order). Numbers that are whole are written without a fraction. */
    fun write(value: Any?): String = StringBuilder().also { append(it, value) }.toString()

    /** The value as JSON text with two spaces of indent per level (a file for people to read, such as an exported rule file), ending with a new line. */
    fun writePretty(value: Any?): String = StringBuilder().also { appendPretty(it, value, 0) }.append('\n').toString()

    private fun appendPretty(out: StringBuilder, value: Any?, depth: Int) {
        val pad = "  ".repeat(depth + 1)
        val end = "  ".repeat(depth)
        when {
            value is List<*> && value.isNotEmpty() -> {
                out.append("[\n")
                value.forEachIndexed { index, item ->
                    out.append(pad)
                    appendPretty(out, item, depth + 1)
                    out.append(if (index < value.size - 1) ",\n" else "\n")
                }
                out.append(end).append(']')
            }
            value is Map<*, *> && value.isNotEmpty() -> {
                out.append("{\n")
                var index = 0
                for ((key, item) in value) {
                    out.append(pad)
                    appendString(out, key.toString())
                    out.append(": ")
                    appendPretty(out, item, depth + 1)
                    out.append(if (index < value.size - 1) ",\n" else "\n")
                    index += 1
                }
                out.append(end).append('}')
            }
            else -> append(out, value)
        }
    }

    private fun append(out: StringBuilder, value: Any?) {
        when (value) {
            null -> out.append("null")
            is Boolean -> out.append(if (value) "true" else "false")
            is Number -> {
                val d = value.toDouble()
                if (d.isNaN() || d.isInfinite()) {
                    out.append("null")
                } else if (d == Math.rint(d) && Math.abs(d) < 9.0e15) {
                    out.append(d.toLong())
                } else {
                    out.append(d)
                }
            }
            is String -> appendString(out, value)
            is List<*> -> {
                out.append('[')
                value.forEachIndexed { index, item ->
                    if (index > 0) out.append(',')
                    append(out, item)
                }
                out.append(']')
            }
            is Map<*, *> -> {
                out.append('{')
                var first = true
                for ((key, item) in value) {
                    if (!first) out.append(',')
                    first = false
                    appendString(out, key.toString())
                    out.append(':')
                    append(out, item)
                }
                out.append('}')
            }
            else -> throw JsonException("Cannot write ${value.javaClass.simpleName}")
        }
    }

    private fun appendString(out: StringBuilder, text: String) {
        out.append('"')
        for (ch in text) {
            when {
                ch == '"' -> out.append("\\\"")
                ch == '\\' -> out.append("\\\\")
                ch == '\n' -> out.append("\\n")
                ch == '\r' -> out.append("\\r")
                ch == '\t' -> out.append("\\t")
                ch < ' ' -> out.append("\\u").append(String.format("%04x", ch.code))
                else -> out.append(ch)
            }
        }
        out.append('"')
    }

    private class Reader(private val text: String) {
        private var pos = 0

        fun atEnd() = pos >= text.length

        fun skipSpace() {
            while (pos < text.length && (text[pos] == ' ' || text[pos] == '\t' || text[pos] == '\n' || text[pos] == '\r')) pos++
        }

        fun value(depth: Int): Any? {
            if (depth > MAX_DEPTH) throw JsonException("Too deep")
            if (atEnd()) throw JsonException("Unexpected end")
            return when (val ch = text[pos]) {
                '{' -> obj(depth)
                '[' -> array(depth)
                '"' -> string()
                't' -> literal("true", true)
                'f' -> literal("false", false)
                'n' -> literal("null", null)
                else -> if (ch == '-' || ch in '0'..'9') number() else throw JsonException("Unexpected character at $pos")
            }
        }

        private fun literal(word: String, result: Any?): Any? {
            if (!text.startsWith(word, pos)) throw JsonException("Unexpected text at $pos")
            pos += word.length
            return result
        }

        private fun obj(depth: Int): Map<String, Any?> {
            pos++
            val map = LinkedHashMap<String, Any?>()
            skipSpace()
            if (peek() == '}') {
                pos++
                return map
            }
            while (true) {
                skipSpace()
                if (peek() != '"') throw JsonException("Expected a key at $pos")
                val key = string()
                skipSpace()
                if (peek() != ':') throw JsonException("Expected : at $pos")
                pos++
                skipSpace()
                map[key] = value(depth + 1)
                skipSpace()
                when (peek()) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return map
                    }
                    else -> throw JsonException("Expected , or } at $pos")
                }
            }
        }

        private fun array(depth: Int): List<Any?> {
            pos++
            val list = ArrayList<Any?>()
            skipSpace()
            if (peek() == ']') {
                pos++
                return list
            }
            while (true) {
                skipSpace()
                list.add(value(depth + 1))
                skipSpace()
                when (peek()) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return list
                    }
                    else -> throw JsonException("Expected , or ] at $pos")
                }
            }
        }

        private fun peek(): Char = if (atEnd()) throw JsonException("Unexpected end") else text[pos]

        private fun string(): String {
            pos++
            val out = StringBuilder()
            while (true) {
                if (atEnd()) throw JsonException("Unterminated string")
                val ch = text[pos++]
                when {
                    ch == '"' -> return out.toString()
                    ch == '\\' -> {
                        if (atEnd()) throw JsonException("Unterminated string")
                        when (val esc = text[pos++]) {
                            '"' -> out.append('"')
                            '\\' -> out.append('\\')
                            '/' -> out.append('/')
                            'b' -> out.append('\b')
                            'f' -> out.append('\u000c')
                            'n' -> out.append('\n')
                            'r' -> out.append('\r')
                            't' -> out.append('\t')
                            'u' -> {
                                if (pos + 4 > text.length) throw JsonException("Bad unicode escape")
                                val hex = text.substring(pos, pos + 4)
                                if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) throw JsonException("Bad unicode escape")
                                out.append(hex.toInt(16).toChar())
                                pos += 4
                            }
                            else -> throw JsonException("Bad escape \\$esc")
                        }
                    }
                    ch < ' ' -> throw JsonException("Control character in a string")
                    else -> out.append(ch)
                }
            }
        }

        private fun number(): Double {
            val start = pos
            if (text[pos] == '-') pos++
            if (atEnd()) throw JsonException("Bad number")
            if (text[pos] == '0') {
                pos++
            } else if (text[pos] in '1'..'9') {
                while (!atEnd() && text[pos] in '0'..'9') pos++
            } else {
                throw JsonException("Bad number")
            }
            if (!atEnd() && text[pos] == '.') {
                pos++
                val digits = pos
                while (!atEnd() && text[pos] in '0'..'9') pos++
                if (pos == digits) throw JsonException("Bad number")
            }
            if (!atEnd() && (text[pos] == 'e' || text[pos] == 'E')) {
                pos++
                if (!atEnd() && (text[pos] == '+' || text[pos] == '-')) pos++
                val digits = pos
                while (!atEnd() && text[pos] in '0'..'9') pos++
                if (pos == digits) throw JsonException("Bad number")
            }
            return text.substring(start, pos).toDouble()
        }
    }
}
