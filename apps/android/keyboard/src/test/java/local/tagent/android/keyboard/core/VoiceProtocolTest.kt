package local.tagent.android.keyboard.core

import local.tagent.android.core.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Replays test-support/speech-protocol.json, the exchanges the page (test/speech-protocol.test.js) and the Mac replay too. */
class VoiceProtocolTest {
    private val cases: List<Map<*, *>> =
        ((Json.parse(File(System.getProperty("tagent.speechProtocol")!!).readText()) as Map<*, *>)["cases"] as List<*>).map { it as Map<*, *> }

    private class Recorded : SpeechSocket, SpeechListener, SpeechScheduler {
        val sends = ArrayList<Any>()
        val events = ArrayList<Map<String, Any>>()
        private val later = ArrayList<Pair<Long, () -> Unit>>()

        override fun sendText(text: String) { sends.add(mapOf("json" to Json.parse(text))) }
        override fun sendBinary(bytes: ByteArray) { sends.add(mapOf("bytes" to bytes.size.toDouble())) }
        override fun close() {}
        override fun onReady() { events.add(mapOf("event" to "ready")) }
        override fun onResult(text: String, sentenceId: Long, final: Boolean) { events.add(mapOf("event" to "result", "text" to text, "id" to sentenceId.toDouble(), "final" to final)) }
        override fun onDone() { events.add(mapOf("event" to "done")) }
        override fun onError(failure: SpeechFailure) { events.add(mapOf("event" to "error", "kind" to failure.kind.name.lowercase())) }

        override fun schedule(delayMs: Long, run: () -> Unit): () -> Unit {
            val entry = delayMs to run
            later.add(entry)
            return { later.remove(entry) }
        }

        /** The pacing, not the finish time-out, which waits for the provider. */
        fun drain() {
            while (true) {
                val next = later.firstOrNull { it.first < SpeechRecognizer.FINISH_TIMEOUT_MS } ?: return
                later.remove(next)
                next.second()
            }
        }
    }

    private fun maskTask(frame: Any): Any {
        val json = (frame as Map<*, *>)["json"] as? Map<*, *> ?: return frame
        val header = json["header"] as? Map<*, *> ?: return frame
        return mapOf("json" to json + ("header" to header + ("task_id" to "*")))
    }

    @Test
    fun everyRecordedExchange() {
        assertTrue(cases.size >= 10)
        for (case in cases) {
            val name = case["name"] as String
            val from = case["config"] as Map<*, *>
            val config = SpeechConfig(
                provider = from["provider"] as? String ?: "bailian", url = from["url"] as String, token = from["token"] as? String ?: "",
                model = from["model"] as? String ?: "", language = from["language"] as? String ?: "", noiseThreshold = from["noiseThreshold"] as? Double,
                vocabularyId = from["vocabularyId"] as? String ?: "", hotwords = from["hotwords"] as? String ?: "",
            )
            assertEquals(name, case["url"], config.address)
            val seen = Recorded()
            val recognizer = SpeechRecognizer(config, seen, seen, seen)
            (case["steps"] as List<*>).map { it as Map<*, *> }.forEachIndexed { index, step ->
                when {
                    step["open"] == true -> recognizer.onOpen()
                    step["server"] != null -> recognizer.onMessage(Json.write(step["server"]))
                    step["audio"] != null -> recognizer.sendAudio(ByteArray((step["audio"] as Double).toInt()))
                    step["finish"] == true -> recognizer.finish()
                    step["socket"] == "close" -> recognizer.onClosed()
                    step["socket"] == "error" -> recognizer.onSocketError()
                }
                seen.drain()
                assertEquals("$name step $index: sends", step["sends"], seen.sends.map(::maskTask))
                val expected = (step["events"] as List<*>).map { event -> (event as Map<*, *>).filterKeys { it != "message" } }
                assertEquals("$name step $index: events", expected, seen.events.toList())
                seen.sends.clear()
                seen.events.clear()
            }
        }
    }
}
