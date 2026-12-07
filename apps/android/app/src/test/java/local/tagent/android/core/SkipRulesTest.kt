package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

// The rule files (core/SkipRules.kt) checked against the fixtures in test-support/skip-rules/, the same files and expectations the engine's tests use
// (test/skip-rules.test.js): the phone and the engine must accept and refuse the same files, with the same error at the same rule.
class SkipRulesTest {
    private val dir = listOf("../../../test-support/skip-rules", "../../test-support/skip-rules", "test-support/skip-rules").map { File(it) }.first { it.isDirectory }

    private fun read(path: String) = File(dir, path).readText(Charsets.UTF_8)

    @Suppress("UNCHECKED_CAST")
    private val expectations = Json.parse(read("expectations.json")) as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private val files = expectations["files"] as Map<String, Map<String, Any?>>

    @Test
    fun everyFixtureHasAnExpectation() {
        val names = File(dir, "files").listFiles { file -> file.name.endsWith(".json") }!!.map { it.name }.sorted()
        assertEquals(files.keys.sorted(), names)
        assertTrue(names.size >= 40)
    }

    @Test
    fun theFixturesAreAcceptedAndRefusedLikeOnTheEngine() {
        for ((name, expected) in files) {
            val result = SkipRules.parse(read("files/$name"))
            if (expected["ok"] == true) {
                assertTrue("$name should be accepted, got $result", result is RuleParse.Ok)
                val ids = (expected["ids"] as List<*>).map { it as String }
                assertEquals(name, ids, (result as RuleParse.Ok).rules.map { it.id })
            } else {
                assertTrue("$name should be refused", result is RuleParse.Failed)
                val wanted = (expected["errors"] as List<*>).map { entry ->
                    val map = entry as Map<*, *>
                    RuleError((map["index"] as? Double)?.toInt(), map["field"] as? String, map["code"] as String)
                }
                assertEquals(name, wanted, (result as RuleParse.Failed).errors)
            }
        }
    }

    @Test
    fun normalisationAgreesWithTheEngine() {
        @Suppress("UNCHECKED_CAST")
        val pairs = expectations["normalize"] as List<List<String>>
        assertTrue(pairs.size >= 20)
        for ((input, expected) in pairs) assertEquals(input, expected, SkipRules.normalize(input))
    }

    @Test
    fun theFullFileGivesTheRulesTheirParts() {
        val ok = SkipRules.parse(read("files/ok-full.json")) as RuleParse.Ok
        assertEquals(5, ok.rules.size)
        val byId = ok.rules.associateBy { it.id }
        val splashAll = byId.getValue("splash-all")
        assertEquals(RuleKind.SPLASH, splashAll.kind)
        assertEquals("com.example.app", splashAll.app)
        assertEquals("com.example.app.Splash", splashAll.activity)
        assertEquals(12, splashAll.windowS)
        assertEquals(2, splashAll.maxTaps)
        assertEquals(0.05, splashAll.maxArea!!, 1e-9)
        val hash = byId.getValue("splash-hash")
        assertNotNull(hash.appHash)
        assertNull(hash.app)
        val back = byId.getValue("popup-hash-back")
        assertEquals(RuleKind.POPUP, back.kind)
        assertTrue(back.back)
        assertNotNull(back.appHash)
        val popup = byId.getValue("popup-text")
        assertTrue(popup.triggers.isNotEmpty())
        assertNotNull(popup.click)
        assertTrue(popup.times in 1..10)
    }

    @Test
    fun unknownFieldsAndNullsAreIgnored() {
        val ok = SkipRules.parse(read("files/ok-nulls-ignored.json"))
        assertTrue(ok is RuleParse.Ok)
    }

    @Test
    fun aFileThatIsTooLargeOrNotJson() {
        assertEquals(listOf(RuleError(null, null, "NOT_JSON")), (SkipRules.parse("not json") as RuleParse.Failed).errors)
        assertEquals(listOf(RuleError(null, null, "TOO_LARGE")), (SkipRules.parse(" ".repeat(SkipRules.MAX_FILE_BYTES + 1)) as RuleParse.Failed).errors)
        assertEquals(listOf(RuleError(null, null, "NOT_OBJECT")), (SkipRules.parse("[]") as RuleParse.Failed).errors)
    }

    @Test
    fun atMostTwentyErrorsAreReported() {
        val rules = (0 until 30).joinToString(",") { """{"app":"com.a.b"}""" }
        val failed = SkipRules.parse("""{"format":"t-agent-skip-rules","version":1,"rules":[$rules]}""") as RuleParse.Failed
        assertEquals(SkipRules.MAX_ERRORS, failed.errors.size)
    }

    // ---- The regular expressions ----

    @Test
    fun theRegexSubset() {
        for (ok in listOf("^skip( ad)?\\s*\\d*$", "skip|close", "[a-z]+", "a{1,3}b", "(?:x)y")) assertNull(ok, SkipRules.regexProblem(ok))
        for (bad in listOf("(a)\\1", "(?=a)b", "(?<!a)b", "(?<n>a)", "\\p{L}", "a**", "[a")) assertNotNull("should refuse $bad", SkipRules.regexProblem(bad))
    }

    // ---- The bundle the phone fetches ----

    private fun bundle(builtin: Boolean = true, off: String = "[]", rules: String = "[]", stamp: String = "s1") =
        """{"format":"t-agent-skip-rules","version":1,"name":"All","builtin":$builtin,"off_apps":$off,"stamp":"$stamp","rules":$rules}"""

    @Test
    fun aBundleGivesTheRulesOfAnApp() {
        val rules = """[
            {"id":"s1","app":"com.a.app","text":["Close ad"]},
            {"id":"s2","app":"*","desc":["Dismiss"]},
            {"id":"p1","kind":"popup","app":"com.a.app","when":[{"text":"Update"}],"click":"back"},
            {"id":"p2","kind":"popup","app_hash":${"com.b.app".hashCode()},"when":[{"view_id":"dlg"}],"click":{"text":"Later"}},
            {"id":"off","app":"com.a.app","text":["Nope"],"enabled":false},
            {"id":"act","app":"com.a.app","activity":"com.a.app.Splash","text":["X ad"]}
        ]"""
        val set = SkipRules.parseBundle(bundle(rules = rules))!!
        assertTrue(set.builtin)
        assertEquals("s1", set.stamp)
        assertEquals(listOf("s1", "s2"), set.splashRules("com.a.app", "com.a.app.Main").drop(1).map { it.id })
        assertTrue("the built-in rule first", set.splashRules("com.a.app", null)[0].builtin)
        assertEquals(listOf("s1", "s2", "act"), set.splashRules("com.a.app", "com.a.app.Splash").drop(1).map { it.id })
        assertEquals(listOf("s2"), set.splashRules("com.c.app", null).drop(1).map { it.id })
        assertEquals(listOf("p1"), set.popupRules("com.a.app", null).map { it.id })
        assertEquals("a rule by the hash of the name", listOf("p2"), set.popupRules("com.b.app", null).map { it.id })
        assertTrue(set.hasPopupRules("com.a.app"))
        assertTrue(set.hasPopupRules("com.b.app"))
        assertFalse(set.hasPopupRules("com.c.app"))
        assertTrue("a disabled rule is dropped", set.rules.none { it.id == "off" })
    }

    @Test
    fun theBuiltinRuleCanBeSwitchedOffAndAnAppCanBeSkipped() {
        val set = SkipRules.parseBundle(bundle(builtin = false, off = """["com.off.app","not a package"]""", rules = """[{"id":"s1","app":"*","text":["Close ad"]},{"id":"p1","kind":"popup","app":"com.off.app","when":[{"text":"x"}],"click":"back"}]"""))!!
        assertFalse(set.builtin)
        assertEquals(setOf("com.off.app"), set.offApps)
        assertEquals(listOf("s1"), set.splashRules("com.a.app", null).map { it.id })
        assertEquals("an app where skipping is off gets nothing", emptyList<SkipRule>(), set.splashRules("com.off.app", null))
        assertEquals(emptyList<SkipRule>(), set.popupRules("com.off.app", null))
        assertFalse(set.hasPopupRules("com.off.app"))
    }

    @Test
    fun aDamagedBundleIsNotUsedAndADamagedRuleIsLeftOut() {
        assertNull(SkipRules.parseBundle("nope"))
        assertNull(SkipRules.parseBundle("[]"))
        assertNull(SkipRules.parseBundle("""{"format":"other","version":1,"rules":[]}"""))
        assertNull(SkipRules.parseBundle("""{"format":"t-agent-skip-rules","version":2,"rules":[]}"""))
        assertNull(SkipRules.parseBundle("""{"format":"t-agent-skip-rules","version":1}"""))
        val set = SkipRules.parseBundle(bundle(rules = """[{"id":"good","app":"com.a.app","text":["Close ad"]},{"id":"bad"},"x",{"id":"bad2","app":"com.a.app","text_regex":"a**"}]"""))!!
        assertEquals(listOf("good"), set.rules.map { it.id })
    }

    @Test
    fun theWordsOfARuleAreNormalised() {
        val set = SkipRules.parseBundle(bundle(rules = """[{"id":"s1","app":"*","text":["Close Ad 3s"],"view_id":["Skip_Btn"]}]"""))!!
        val rule = set.rules.single()
        assertEquals(listOf("closead"), rule.texts)
        assertEquals(listOf("skip_btn"), rule.viewIds)
    }

    // ---- Merging two lists, and the address ----

    @Test
    fun theAddressesAndTheFetchInterval() {
        assertEquals("https://e.example/api/android-app/skip-rules", SkipRules.rulesUrl("https://e.example/"))
        assertEquals("https://e.example/api/android-app/skip-rules/off-apps", SkipRules.offAppsUrl("https://e.example"))
        assertEquals("""{"add":["com.a.app"]}""", SkipRules.offAppsBody("com.a.app", true))
        assertEquals("""{"remove":["com.a.app"]}""", SkipRules.offAppsBody("com.a.app", false))
        assertTrue(SkipRules.shouldFetch(null, 1000))
        assertFalse(SkipRules.shouldFetch(1000, 1000 + SkipRules.FETCH_INTERVAL_MS - 1))
        assertTrue(SkipRules.shouldFetch(1000, 1000 + SkipRules.FETCH_INTERVAL_MS))
        assertTrue("the clock went back", SkipRules.shouldFetch(5000, 1000))
        assertTrue(SkipRules.isPackageName("com.a.app"))
        assertFalse(SkipRules.isPackageName("not a package"))
        assertFalse(SkipRules.isPackageName(""))
    }
}
