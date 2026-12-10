package local.tagent.android.core

import java.util.Base64

/** Helpers shared by the unit tests: pairing links, and a fake clock, timers and health answers for the state machine. */
object Fixtures {
    val goodCode = "A".repeat(20) + "-" + "b".repeat(11) + "_" + "9".repeat(10)

    fun base64Url(text: String): String = Base64.getUrlEncoder().withoutPadding().encodeToString(text.toByteArray(Charsets.UTF_8))

    fun linkText(json: String): String = "t-agent://pair?d=" + base64Url(json)

    fun entry(name: String, id: String, urls: String) = """{"name":"$name","id":"$id","urls":$urls}"""

    /** The JSON of a good link with fields replaced: a value of null removes the field. */
    fun json(vararg changes: Pair<String, String?>): String {
        val fields = linkedMapOf(
            "v" to "1",
            "name" to "\"T01\"",
            "id" to "\"abc-123\"",
            "urls" to "[\"https://example.com\",\"http://192.168.1.20:3000\"]",
            "pair" to "\"/torin/hide/login/app-pair\"",
            "code" to "\"$goodCode\"",
            "exp" to "1765000000000",
            "linked" to "[${entry("K01", "k-1", "[\"https://k.example.com/\"]")}]",
        )
        for ((key, value) in changes) if (value == null) fields.remove(key) else fields[key] = value
        return fields.entries.joinToString(",", "{", "}") { "\"${it.key}\":${it.value}" }
    }

    fun parsed(vararg changes: Pair<String, String?>): PairingLink? =
        (Pairing.parse(linkText(json(*changes))) as? PairingParse.Success)?.link

    fun refusal(text: String): PairingError? = (Pairing.parse(text) as? PairingParse.Failure)?.reason

    fun quoted(text: String) = "\"" + text + "\""
}

class FakeTimer(val fireAt: Double, val block: () -> Unit) : Cancellable {
    var cancelled = false
    override fun cancel() {
        cancelled = true
    }
}

/** A clock, timers and health answers that move only when the test says so. */
class FakeWorld {
    var seconds = 1_000_000.0
    val timers = ArrayList<FakeTimer>()
    val requests = ArrayList<Pair<String, (ProbeResult) -> Unit>>()
    val asked = ArrayList<String>()

    val nowMs: Long get() = (seconds * 1000).toLong()
    val scheduler: Scheduler = { delay, block ->
        val timer = FakeTimer(seconds + delay, block)
        timers.add(timer)
        timer
    }
    val healthCheck: HealthCheck = { base, answer ->
        asked.add(base)
        requests.add(base to answer)
    }
    val pendingTimers: List<FakeTimer> get() = timers.filter { !it.cancelled }

    fun advance(delta: Double) {
        val end = seconds + delta
        while (true) {
            val next = pendingTimers.filter { it.fireAt <= end }.minByOrNull { it.fireAt } ?: break
            next.cancelled = true
            seconds = Math.max(seconds, next.fireAt)
            next.block()
        }
        seconds = end
    }

    /** Answers the newest open request for [url]; false when there is none. */
    fun answer(url: String, result: ProbeResult): Boolean {
        val index = requests.indexOfLast { it.first == url }
        if (index < 0) return false
        requests.removeAt(index).second(result)
        return true
    }

    fun answerAll(result: ProbeResult) {
        while (requests.isNotEmpty()) requests.removeAt(0).second(result)
    }

    fun clearAsked() = asked.clear()
}

val answered = ProbeResult.Answered(200)
