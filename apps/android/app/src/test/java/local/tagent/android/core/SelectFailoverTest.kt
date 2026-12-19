package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SelectFailoverTest {
    private fun sel(name: String, now: String?, vararg members: String, type: String = "Selector") =
        MihomoApi.Group(name, type, now, members.map { MihomoApi.Proxy(it, "Trojan", null) })

    private fun health(dead: Set<String>, delays: Map<String, Long> = emptyMap()) = SelectFailover.Health(dead, delays)

    @Test
    fun theNodesOfTheRouteAreReadAndAnOlderEngineHasNone() {
        val h = SelectFailover.parseNodes(mapOf("A" to mapOf("alive" to true, "delay" to 120.0), "B" to mapOf("alive" to false, "delay" to 0.0), "C" to 3, "" to mapOf("alive" to true)))!!
        assertEquals(setOf("B"), h.dead)
        assertEquals(mapOf("A" to 120L), h.delays)
        assertNull(SelectFailover.parseNodes(null))
        assertEquals(SelectFailover.Counts(1, 1), SelectFailover.counts(mapOf("A" to mapOf("alive" to true), "B" to mapOf("alive" to false))))
        assertEquals(setOf("x"), SelectFailover.parseDead(listOf("x", 3, "")))
        assertNull(SelectFailover.parseDead(null))
        val choices = EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{},"nodes":{"A":{"alive":true,"delay":50}}}""")!!
        assertEquals(setOf<String>(), choices.health!!.dead)
        assertNull(EngineNodes.parseChoices("""{"enabled":true,"testing":true,"groups":{}}""")!!.health)
    }

    @Test
    fun aDeadNodeOfASelectGroupIsReplacedByTheAliveMemberWithTheLowestDelay() {
        val gpt = sel("GPT", "A", "A", "B", "C", "DIRECT")
        val plan = SelectFailover.plan(listOf(gpt), health(setOf("A"), mapOf("B" to 200, "C" to 80)), emptyMap())
        assertEquals(listOf(SelectFailover.Switch("GPT", "A", "C")), plan.switches)
        assertEquals(mapOf("GPT" to SelectFailover.Pick("A", "C")), plan.picks)
    }

    @Test
    fun aWorkingNodeAnOlderEngineAndGroupsWithoutAliveMembersAreLeftAlone() {
        val gpt = sel("GPT", "A", "A", "B")
        assertTrue(SelectFailover.plan(listOf(gpt), health(setOf("B")), emptyMap()).switches.isEmpty())
        assertTrue(SelectFailover.plan(listOf(gpt), null, emptyMap()).switches.isEmpty())
        assertTrue("no alive member", SelectFailover.plan(listOf(gpt), health(setOf("A", "B")), emptyMap()).switches.isEmpty())
        assertTrue("url-test groups are pinned elsewhere", SelectFailover.plan(listOf(sel("Auto", "A", "A", "B", type = "URLTest")), health(setOf("A")), emptyMap()).switches.isEmpty())
    }

    @Test
    fun theSpecialOutboundsAreNeverLeftNorChosen() {
        assertTrue(SelectFailover.plan(listOf(sel("G", "DIRECT", "DIRECT", "A")), health(setOf("A")), emptyMap()).switches.isEmpty())
        assertTrue(SelectFailover.plan(listOf(sel("G", "A", "A", "DIRECT", "REJECT", "PASS", "REJECT-DROP")), health(setOf("A")), emptyMap()).switches.isEmpty())
        assertEquals("B", SelectFailover.plan(listOf(sel("G", "A", "A", "DIRECT", "B")), health(setOf("A")), emptyMap()).switches.single().to)
    }

    @Test
    fun aMemberThatIsAGroupWorksWhenItsOwnCurrentNodeWorks() {
        val auto = sel("Auto", "H1", "H1", "H2", type = "URLTest")
        val dead = sel("DeadAuto", "H3", "H3", type = "URLTest")
        val gpt = sel("GPT", "A", "A", "Auto", "DeadAuto")
        val plan = SelectFailover.plan(listOf(gpt, auto, dead), health(setOf("A", "H3"), mapOf("H1" to 100)), emptyMap())
        assertEquals("Auto", plan.switches.single().to)
        // A cycle never counts as alive.
        val x = sel("X", "Y", "Y")
        val y = sel("Y", "X", "X")
        assertTrue(SelectFailover.plan(listOf(sel("G", "A", "A", "X"), x, y), health(setOf("A")), emptyMap()).switches.isEmpty())
    }

    @Test
    fun theOriginalPickIsRememberedAndComesBackWhenItWorksAgain() {
        val pick = SelectFailover.Pick("A", "C")
        val onC = sel("GPT", "C", "A", "B", "C")
        val back = SelectFailover.plan(listOf(onC), health(emptySet()), mapOf("GPT" to pick))
        assertEquals(listOf(SelectFailover.Switch("GPT", "C", "A", back = true)), back.switches)
        assertTrue(back.picks.isEmpty())
        val stay = SelectFailover.plan(listOf(onC), health(setOf("A")), mapOf("GPT" to pick))
        assertTrue(stay.switches.isEmpty())
        assertEquals(mapOf("GPT" to pick), stay.picks)
        // The replacement dies too: another one, the original stays remembered.
        val again = SelectFailover.plan(listOf(onC), health(setOf("A", "C"), mapOf("B" to 90)), mapOf("GPT" to pick))
        assertEquals(SelectFailover.Switch("GPT", "C", "B"), again.switches.single())
        assertEquals(SelectFailover.Pick("A", "B"), again.picks["GPT"])
    }

    @Test
    fun aHandPickForgetsTheRememberedPick() {
        val pick = SelectFailover.Pick("A", "C")
        val byHand = sel("GPT", "B", "A", "B", "C")
        val plan = SelectFailover.plan(listOf(byHand), health(emptySet()), mapOf("GPT" to pick))
        assertTrue(plan.switches.isEmpty())
        assertTrue(plan.picks.isEmpty())
        val back = sel("GPT", "A", "A", "B", "C")
        assertTrue("the person went back to the original", SelectFailover.plan(listOf(back), health(emptySet()), mapOf("GPT" to pick)).picks.isEmpty())
        val direct = sel("GPT", "DIRECT", "A", "DIRECT", "C")
        assertTrue(SelectFailover.plan(listOf(direct), health(emptySet()), mapOf("GPT" to pick)).picks.isEmpty())
    }

    @Test
    fun theGroupsTheEngineChoosesForAreLeftAlone() {
        val gpt = sel("GPT", "A", "A", "B")
        val auto = sel("Auto", "A", "A", "B")
        val plan = SelectFailover.plan(listOf(gpt, auto), health(setOf("A"), mapOf("B" to 90)), emptyMap(), skip = setOf("Auto"))
        assertEquals(listOf(SelectFailover.Switch("GPT", "A", "B")), plan.switches)
    }

    @Test
    fun theNodesInUseAreTheLeavesOfEveryGroupWithoutSpecialOutboundsCyclesOrRepeats() {
        val groups = listOf(
            sel("Proxy", "Auto", "Auto", "C", "DIRECT"),
            sel("Auto", "A", "A", "B"),
            sel("GPT", "A", "A", "C"),
            sel("Video", "DIRECT", "DIRECT", "C"),
            sel("Loop1", "Loop2", "Loop2"),
            sel("Loop2", "Loop1", "Loop1"),
            MihomoApi.Group("Empty", "Selector", null, emptyList()),
            sel("Far", "C", "C"),
        )
        assertEquals(listOf("A", "C"), SelectFailover.inUse(groups))
        assertEquals(emptyList<String>(), SelectFailover.inUse(emptyList()))
        val many = (1..70).map { sel("G$it", "n$it", "n$it") }
        assertEquals(64, SelectFailover.inUse(many).size)
        assertEquals(emptyList<String>(), SelectFailover.inUse(listOf(sel("Long", "x".repeat(201), "x".repeat(201)))))
    }

    @Test
    fun theInUseListIsSentWhenItChangedOrIsFiveMinutesOldAndTheBodyIsJson() {
        val t = 1_000_000L
        assertTrue(SelectFailover.inUseDue(listOf("A"), null, null, t))
        assertFalse(SelectFailover.inUseDue(listOf("A", "B"), listOf("B", "A"), t, t + 4 * 60_000))
        assertTrue("changed", SelectFailover.inUseDue(listOf("A"), listOf("B"), t, t + 1000))
        assertTrue("old", SelectFailover.inUseDue(listOf("A"), listOf("A"), t, t + 5 * 60_000))
        assertEquals("""{"nodes":["A","B"]}""", SelectFailover.inUseBody(listOf("A", "B")))
    }

    @Test
    fun theRememberedPicksSurviveTheStoreOnlyForTheSameProfile() {
        val picks = mapOf("GPT" to SelectFailover.Pick("A", "C"))
        val key = SelectFailover.profileKey("proxies: []")
        val text = SelectFailover.encodePicks(key, picks)
        assertEquals(picks, SelectFailover.decodePicks(text, key))
        assertTrue(SelectFailover.decodePicks(text, SelectFailover.profileKey("other")).isEmpty())
        assertTrue(SelectFailover.decodePicks("nonsense", key).isEmpty())
        assertTrue(SelectFailover.decodePicks(null, key).isEmpty())
    }
}
