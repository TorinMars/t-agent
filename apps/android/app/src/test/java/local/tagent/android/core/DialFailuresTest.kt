package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.OffsetDateTime

class DialFailuresTest {
    private val t0 = OffsetDateTime.parse("2026-12-19T10:00:00+08:00").toInstant().toEpochMilli()

    private fun line(offsetS: Int, outbound: String, target: String, rule: String = " (match Match/)", level: String = "warning"): String {
        val time = OffsetDateTime.parse("2026-12-19T10:00:00.123456789+08:00").plusSeconds(offsetS.toLong())
        return "time=\"$time\" level=$level msg=\"[TCP] dial $outbound$rule 198.18.0.1:5555 --> $target error: HK 01[ss]: connect failed: dial tcp 1.2.3.4:443: i/o timeout\""
    }

    private fun sel(name: String, now: String?, vararg members: String) =
        MihomoApi.Group(name, "Selector", now, members.map { MihomoApi.Proxy(it, "Trojan", null) })

    private val groups = listOf(sel("Proxy", "Auto", "Auto", "C", "DIRECT"), sel("Auto", "HK 01", "HK 01", "JP 02"), sel("GPT", "C", "C", "JP 02"))
    private val byName = groups.associateBy { it.name }

    @Test
    fun aDialErrorLineOfTheCoreIsParsedWithItsOutboundAndTarget() {
        val failure = DialFailures.parse(line(0, "Proxy", "www.example.com:443"))!!
        assertEquals("Proxy", failure.outbound)
        assertEquals("www.example.com:443", failure.target)
        assertEquals(t0 + 123, failure.atMs)
        assertEquals("HK 01", DialFailures.parse(line(0, "HK 01", "a.example:443", rule = " (match RuleSet/google)"))!!.outbound)
        assertEquals("a name with spaces and no rule text", "Node 3 x", DialFailures.parse(line(0, "Node 3 x", "a.example:443", rule = ""))!!.outbound)
        assertEquals("UDP too", "Proxy", DialFailures.parse(line(0, "Proxy", "dns.example:53").replace("[TCP]", "[UDP]"))!!.outbound)
        assertEquals("error level", "Proxy", DialFailures.parse(line(0, "Proxy", "a.example:443", level = "error"))!!.outbound)
    }

    @Test
    fun otherLinesAreNotDialFailures() {
        assertNull(DialFailures.parse("""time="2026-12-19T10:00:00+08:00" level=info msg="[TCP] 198.18.0.1:5555 --> a.example:443 match Match using Proxy[HK 01]""""))
        assertNull(DialFailures.parse("""time="2026-12-19T10:00:00+08:00" level=warning msg="app: protect: a socket was not protected""""))
        assertNull(DialFailures.parse("""time="2026-12-19T10:00:00+08:00" level=warning msg="[DNS] resolve a.example error: timeout""""))
        assertNull(DialFailures.parse(line(0, "Proxy", "a.example:443", level = "info")))
        assertNull(DialFailures.parse("nonsense"))
        assertNull(DialFailures.parse("""time="not a time" level=warning msg="[TCP] dial Proxy 1.1.1.1:1 --> a.example:443 error: x""""))
    }

    @Test
    fun onlyRecentLinesCount() {
        val lines = listOf(line(0, "Proxy", "a:1"), line(200, "Proxy", "b:1"), line(400, "Proxy", "c:1"))
        assertEquals(2, DialFailures.failures(lines, 0L, t0 + 400_000).size)
        assertEquals("a line the last look saw", 1, DialFailures.failures(lines, t0 + 300_000, t0 + 400_000).size)
    }

    @Test
    fun theOutboundIsResolvedToTheLeafNodeTheGroupIsOn() {
        assertEquals("HK 01", DialFailures.leaf("Proxy", byName))
        assertEquals("HK 01", DialFailures.leaf("Auto", byName))
        assertEquals("C", DialFailures.leaf("GPT", byName))
        assertEquals("a node itself", "JP 02", DialFailures.leaf("JP 02", byName))
        assertNull(DialFailures.leaf("DIRECT", byName))
        assertNull("a group on DIRECT", DialFailures.leaf("D", mapOf("D" to sel("D", "DIRECT", "DIRECT"))))
        assertNull("a cycle", DialFailures.leaf("X", mapOf("X" to sel("X", "Y", "Y"), "Y" to sel("Y", "X", "X"))))
        assertNull("a group without now", DialFailures.leaf("E", mapOf("E" to MihomoApi.Group("E", "Selector", null, emptyList()))))
    }

    private fun failures(vararg pairs: Pair<Int, String>, outbound: String = "Proxy") =
        pairs.map { (s, target) -> DialFailures.Failure(t0 + s * 1000L, outbound, target) }

    @Test
    fun threeFailuresInAMinuteToTwoTargetsMakeANodeSuspect() {
        assertEquals(listOf("HK 01"), DialFailures.suspects(failures(0 to "a:443", 20 to "b:443", 40 to "a:443"), byName))
        assertEquals("the minute counts: the third is 61 s after the first", emptyList<String>(), DialFailures.suspects(failures(0 to "a:443", 20 to "b:443", 61 to "a:443"), byName))
        assertEquals("on the edge", listOf("HK 01"), DialFailures.suspects(failures(0 to "a:443", 20 to "b:443", 60 to "a:443"), byName))
        assertEquals("two failures are not enough", emptyList<String>(), DialFailures.suspects(failures(0 to "a:443", 10 to "b:443"), byName))
        assertEquals("one target only: that site is down, not the node", emptyList<String>(), DialFailures.suspects(failures(0 to "a:443", 10 to "a:443", 20 to "a:443"), byName))
        assertEquals("a later window of a long list", listOf("HK 01"), DialFailures.suspects(failures(0 to "a:443", 300 to "a:443", 310 to "b:443", 320 to "c:443"), byName))
    }

    @Test
    fun nodesOfOtherGroupsSpecialOutboundsAndSkippedNodesAreHandledSeparately() {
        val mixed = failures(0 to "a:1", 5 to "b:1", 10 to "c:1", outbound = "GPT") + failures(0 to "a:1", 5 to "b:1", 10 to "c:1", outbound = "Auto") + failures(0 to "a:1", 5 to "b:1", 10 to "c:1", outbound = "DIRECT")
        assertEquals(listOf("C", "HK 01"), DialFailures.suspects(mixed, byName).sorted())
        assertEquals(listOf("HK 01"), DialFailures.suspects(mixed, byName, skip = setOf("C")))
        val split = failures(0 to "a:1", 5 to "b:1", outbound = "Auto") + failures(10 to "c:1", outbound = "HK 01")
        assertEquals("a group and its node count together", listOf("HK 01"), DialFailures.suspects(split, byName))
        val many = (1..5).flatMap { index -> failures(0 to "a:1", 5 to "b:1", 10 to "c:1", outbound = "N$index") }
        assertEquals(3, DialFailures.suspects(many, emptyMap()).size)
    }

    @Test
    fun theBadListExpiresAfterThirtyMinutesAndCountsAsDead() {
        val bad = mapOf("A" to t0, "B" to t0 + 20 * 60_000)
        assertEquals(emptyList<String>(), DialFailures.expired(bad, t0 + 29 * 60_000))
        assertEquals(listOf("A"), DialFailures.expired(bad, t0 + 30 * 60_000))
        assertEquals(listOf("A", "B"), DialFailures.expired(bad, t0 + 50 * 60_000).sorted())
        val health = SelectFailover.Health(setOf("X"), mapOf("B" to 80L))
        assertEquals(health, DialFailures.effective(health, emptySet()))
        assertEquals(SelectFailover.Health(setOf("X", "A"), mapOf("B" to 80L)), DialFailures.effective(health, setOf("A")))
        assertEquals(SelectFailover.Health(setOf("A"), emptyMap()), DialFailures.effective(null, setOf("A")))
        assertNull("an older engine and nothing bad", DialFailures.effective(null, emptySet()))
    }

    @Test
    fun theEnginesChoiceOfABadNodeIsReplacedByTheBestOtherAliveNode() {
        val auto = sel("Auto", "A", "A", "B", "C", "DIRECT")
        val health = DialFailures.effective(SelectFailover.Health(emptySet(), mapOf("A" to 50L, "B" to 200L, "C" to 90L)), setOf("A"))!!
        assertEquals(listOf("Auto" to "C"), EngineNodes.pins(mapOf("Auto" to "A"), listOf(auto), setOf("Auto"), health))
        val healthy = SelectFailover.Health(emptySet(), mapOf("A" to 50L))
        assertTrue("without a bad node the engine's choice stays", EngineNodes.pins(mapOf("Auto" to "A"), listOf(auto), setOf("Auto"), healthy).isEmpty())
        assertEquals("a select group of the profile moves away too", listOf(SelectFailover.Switch("Auto", "A", "C")), SelectFailover.plan(listOf(auto), health, emptyMap()).switches)
    }

    @Test
    fun theTestOfANodeByThePhonePassesOnlyWithAGoodDelay() {
        assertTrue(DialFailures.testPassed(200, """{"delay":120}"""))
        assertFalse(DialFailures.testPassed(200, """{"delay":0}"""))
        assertFalse(DialFailures.testPassed(504, """{"message":"Timeout"}"""))
        assertFalse(DialFailures.testPassed(null, null))
        assertFalse(DialFailures.testPassed(200, "nonsense"))
    }
}
