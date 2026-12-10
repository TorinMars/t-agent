package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The rules of skipping ads as the app edits them (Settings > Skip ads): addresses, bodies, the engine's view, the export text, refusals and summaries. The
// samples are invented (made-up package names, hashes and texts).
class SkipRulesTransferTest {
    private val base = "https://t.example.com/"

    @Test
    fun addresses() {
        assertEquals("https://t.example.com/api/android-app/skip-rules/import", SkipRulesTransfer.importUrl(base))
        assertEquals("https://t.example.com/api/android-app/skip-rules/convert", SkipRulesTransfer.convertUrl(base))
        assertEquals("https://t.example.com/api/android-app/skip-rules/builtin", SkipRulesTransfer.builtinUrl(base))
        assertEquals("https://t.example.com/api/android-app/skip-rules?summary=1", SkipRulesTransfer.viewUrl(base))
        assertEquals("https://t.example.com/api/android-app/skip-rules/sets/set-1_a.b", SkipRulesTransfer.setUrl(base, "set-1_a.b"))
        assertEquals("https://t.example.com/api/android-app/skip-rules/sets/a%2Fb%20c/refresh", SkipRulesTransfer.refreshUrl(base, "a/b c"))
        assertEquals("https://t.example.com/api/android-app/skip-rules/sets/s1/export", SkipRulesTransfer.exportSetUrl(base, "s1"))
    }

    @Test
    fun bodies() {
        assertEquals("""{"content":"{}","file_name":"mine.json"}""", SkipRulesTransfer.importFileBody("{}", "mine.json"))
        assertEquals("""{"url":"https://raw.example.com/x.json"}""", SkipRulesTransfer.importAddressBody(" https://raw.example.com/x.json "))
        assertEquals("""{"enabled":false}""", SkipRulesTransfer.enabledBody(false))
        val converted = SkipRulesTransfer.Converted("{\"rules\":[]}", "x", mapOf("apps" to 2.0), "https://raw.example.com/l.json", "")
        assertEquals(
            """{"content":"{\"rules\":[]}","file_name":"","converted":{"url":"https://raw.example.com/l.json","summary":{"apps":2}}}""",
            SkipRulesTransfer.importConvertedBody(converted),
        )
    }

    @Test
    fun whatMayBeImported() {
        assertTrue(SkipRulesTransfer.looksLikeRuleFile("  {\"format\":\"t-agent-skip-rules\"} "))
        assertTrue(SkipRulesTransfer.looksLikeRuleFile("[{\"123\":\"{}\"}]"))
        assertFalse(SkipRulesTransfer.looksLikeRuleFile("hello"))
        assertFalse(SkipRulesTransfer.looksLikeRuleFile(""))
        assertFalse(SkipRulesTransfer.looksLikeRuleFile("{" + "a".repeat(SkipRules.MAX_FILE_BYTES)))
        assertTrue(SkipRulesTransfer.isHttpsAddress("https://raw.example.com/rules.json"))
        assertFalse(SkipRulesTransfer.isHttpsAddress("http://raw.example.com/rules.json"))
        assertFalse(SkipRulesTransfer.isHttpsAddress("https://raw.example.com/a b"))
        assertFalse(SkipRulesTransfer.isHttpsAddress("https://"))
    }

    private val viewText = """{"builtin":{"enabled":false},"sets":[
        {"id":"s1","name":"Mine","source":{"type":"file","file_name":"mine.json"},"enabled":true,"imported_at":1,"last_update":1765000000000,"last_error":null,
         "rule_count":3,"summary":null,"kinds":{"splash":2,"popup":1}},
        {"id":"s2","name":"Shared","source":{"type":"url","url":"https://raw.example.com/l.json","format":"litiaotiao"},"enabled":false,"last_update":null,
         "last_error":"The address answered 404","rule_count":1,"summary":{"apps":1,"rules_converted":1},"kinds":{"splash":0,"popup":1}},
        {"name":"no id"}],
      "off_apps":["com.example.app","bad name"],"limits":{"sets":10}}"""

    @Test
    fun theEnginesView() {
        val view = SkipRulesTransfer.parseView(viewText)!!
        assertFalse(view.builtin)
        assertEquals(listOf("s1", "s2"), view.sets.map { it.id })
        val mine = view.sets[0]
        assertEquals("mine.json", mine.source)
        assertFalse(mine.fromAddress)
        assertEquals(3, mine.ruleCount)
        assertEquals(2, mine.splash)
        assertEquals(1, mine.popup)
        assertEquals(1765000000000L, mine.lastUpdateMs)
        val shared = view.sets[1]
        assertTrue(shared.fromAddress)
        assertTrue(shared.litiaotiao)
        assertFalse(shared.enabled)
        assertEquals("https://raw.example.com/l.json", shared.source)
        assertEquals("The address answered 404", shared.lastError)
        assertEquals(listOf("com.example.app"), view.offApps)
        assertNull(SkipRulesTransfer.parseView("""{"error":"APP_MAIN_ENGINE_ONLY"}"""))
        assertEquals("s9", SkipRulesTransfer.importedSet("""{"set":{"id":"s9","name":"New","source":{"type":"file","file_name":"pasted.json"},"rule_count":1}}""")?.id)
        assertNull(SkipRulesTransfer.importedSet("{}"))
    }

    @Test
    fun theExportIsOneRuleFileOfOurFormat() {
        val bundle = """{"format":"t-agent-skip-rules","version":1,"name":"T-Agent rules","builtin":true,"off_apps":["com.example.app"],
            "rules":[{"id":"s1.1","app":"com.example.app","text":["Skip"]},{"id":"s1.2","kind":"popup","app":"com.example.app","when":[{"text":"Later?"}],"click":"back"}],
            "stamp":"abc","sets":[{"id":"s1"}],"limits":{}}"""
        val text = SkipRulesTransfer.exportText(bundle, "2026-12-10T08:00:00Z")!!
        assertTrue(text.endsWith("}\n"))
        assertTrue("pretty, for people to read", text.contains("\n  \"rules\": [\n"))
        val parsed = Json.parse(text) as Map<*, *>
        assertEquals(listOf("format", "version", "name", "updated_at", "rules"), parsed.keys.toList())
        assertEquals("2026-12-10T08:00:00Z", parsed["updated_at"])
        assertEquals(2, SkipRulesTransfer.ruleCount(text))
        // Our own parser takes it back: the export can be imported again.
        assertTrue(SkipRules.parse(text) is RuleParse.Ok)
        assertEquals(2, (SkipRules.parse(text) as RuleParse.Ok).rules.size)
        assertNull(SkipRulesTransfer.exportText("""{"format":"other","rules":[]}""", "x"))
        assertNull(SkipRulesTransfer.exportText("nope", "x"))
        val empty = SkipRulesTransfer.exportText("""{"format":"t-agent-skip-rules","rules":[]}""", "x")!!
        assertEquals(0, SkipRulesTransfer.ruleCount(empty))
    }

    @Test
    fun refusalsAndSummaries() {
        assertEquals(
            listOf("Rule 3, window_s: This value is out of range", "Rule 5, app: This field is required"),
            SkipRulesTransfer.errorLines("""{"error":"SKIP_RULES_INVALID","message":"The file has 2 errors","errors":[{"message":"Rule 3, window_s: This value is out of range"},{"message":"Rule 5, app: This field is required"}]}"""),
        )
        assertEquals(listOf("This address is a web page, not a rule file"), SkipRulesTransfer.errorLines("""{"error":"X","message":"This address is a web page, not a rule file"}"""))
        assertEquals(emptyList<String>(), SkipRulesTransfer.errorLines("oops"))
        val lines = SkipRulesTransfer.summaryLines(
            Json.parse(
                """{"apps":2,"rules_converted":5,"skipped_total":3,"rules_skipped":[{"app_hash":-12345,"index":0,"reason":"EMPTY_ACTION"},{"app_hash":777,"index":4,"reason":"WHO"}],
                   "apps_skipped":[{"app_hash":"999999999999","reason":"BAD_HASH"}],"repaired":1,"ignored_flags":{"unite_popup_rules":2},"ignored_rule_keys":4}""",
            ) as Map<*, *>,
        )
        val line = SkipRulesTransfer::SummaryLine
        assertEquals(
            listOf(
                line(SkipRulesTransfer.LineKind.APPS, 2, "", 0, null, emptyList()), line(SkipRulesTransfer.LineKind.CONVERTED, 5, "", 0, null, emptyList()), line(SkipRulesTransfer.LineKind.SKIPPED, 3, "", 0, null, emptyList()),
                line(SkipRulesTransfer.LineKind.RULE_SKIPPED, 0, "-12345", 1, SkipRulesTransfer.SkipReason.EMPTY_ACTION, emptyList()), line(SkipRulesTransfer.LineKind.RULE_SKIPPED, 0, "777", 5, SkipRulesTransfer.SkipReason.INVALID, emptyList()),
                line(SkipRulesTransfer.LineKind.MORE, 0, "", 0, null, emptyList()), line(SkipRulesTransfer.LineKind.APP_SKIPPED, 0, "999999999999", 0, SkipRulesTransfer.SkipReason.BAD_HASH, emptyList()),
                line(SkipRulesTransfer.LineKind.REPAIRED, 1, "", 0, null, emptyList()), line(SkipRulesTransfer.LineKind.IGNORED_FLAGS, 0, "", 0, null, listOf("unite_popup_rules (2)")),
                line(SkipRulesTransfer.LineKind.IGNORED_KEYS, 4, "", 0, null, emptyList()),
            ),
            lines,
        )
        assertEquals(SkipRulesTransfer.SkipReason.INVALID, SkipRulesTransfer.reason("INVALID"))
        assertEquals(SkipRulesTransfer.SkipReason.TEXT_TOO_LONG, SkipRulesTransfer.reason("TEXT_TOO_LONG"))
        assertEquals(emptyList<SkipRulesTransfer.SummaryLine>(), SkipRulesTransfer.summaryLines(null))
        val converted = SkipRulesTransfer.parseConverted("""{"rules":{"format":"t-agent-skip-rules","version":1,"name":"LiTiaotiao rules","rules":[]},"summary":{"apps":0}}""", "", "l.json")!!
        assertEquals("LiTiaotiao rules", converted.name)
        assertEquals("l.json", converted.fileName)
        assertNotNull(converted.summary)
        assertTrue(converted.rulesText.startsWith("{\n"))
        assertNull(SkipRulesTransfer.parseConverted("{}", "", ""))
    }
}
