package local.tagent.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The pure rules of the skipping of splash ads and pop-ups (core/SkipAd.kt). Chinese words are written with escapes: the source of this app has no CJK
// text (test/android-app.test.js). SKIP = "skip", SKIP_AD = "skip ad", CLOSE_AD = "close ad" in Chinese.
class SkipAdTest {
    private val SKIP = "\u8df3\u8fc7"
    private val SKIP_AD = "\u8df3\u8fc7\u5e7f\u544a"
    private val CLOSE_AD = "\u5173\u95ed\u5e7f\u544a"
    private val SECOND = "\u79d2"
    private val AFTER = "\u540e"
    private val screen = Screen(1080, 2400)

    private fun node(
        text: String? = null,
        desc: String? = null,
        id: String? = null,
        clickable: Boolean = true,
        editable: Boolean = false,
        bounds: Bounds = Bounds(900, 100, 1040, 180),
        visible: Boolean = true,
    ) = SkipNode(text, desc, id, clickable, editable, bounds, visible)

    private fun rule(builtin: Boolean = false, kind: RuleKind = RuleKind.SPLASH, windowS: Int = 8, maxTaps: Int = 1, maxArea: Double? = null, texts: List<String> = emptyList(), descs: List<String> = emptyList(), viewIds: List<String> = emptyList(), regex: String? = null) =
        SkipRule(
            id = "r", kind = kind, app = "*", appHash = null, activity = null, enabled = true, maxArea = maxArea, builtin = builtin, windowS = windowS, maxTaps = maxTaps,
            texts = texts.map { SkipRules.normalize(it) }, descs = descs.map { SkipRules.normalize(it) }, viewIds = viewIds.map { it.lowercase() }, regex = regex?.let { Regex(it, RegexOption.IGNORE_CASE) },
        )

    // ---- The words of the built-in rule ----

    @Test
    fun acceptedForms() {
        val accepted = listOf(
            SKIP, SKIP_AD, CLOSE_AD, "skip", "Skip", "SKIP", "skip ad", "Skip Ad", "SKIP ADS", "skip ads", "Skip Ads",
            // countdowns before and after, in digits, with seconds in several forms, with brackets of both widths, with separators
            "$SKIP 3", "3 $SKIP", "3s $SKIP", "3S $SKIP", "$SKIP 3s", "$SKIP(5)", "$SKIP\uff085\uff09", "$SKIP (5s)", "5 $SECOND$AFTER$SKIP", "5$SECOND$AFTER$SKIP", "$SKIP 5 $SECOND",
            "$SKIP | 3", "$SKIP_AD | 3", "$SKIP_AD|3", "$CLOSE_AD 3", "3 | $SKIP", "$SKIP/3", "$SKIP:3", "$SKIP >", "$SKIP \u203a",
            "Skip 5s", "Skip (3)", "skip 3 sec", "Skip 3 seconds", "5s Skip", "Skip ads | 3", "Skip Ad: 5", "skip / 3", "  skip  ", "\uff33kip", "S k i p",
            // spaces inside the word and full-width digits
            "$SKIP \uff13", "\uff13s $SKIP", "$SKIP  3  ",
        )
        for (text in accepted) assertTrue("should accept <$text>", SkipAd.builtinWord(text))
    }

    @Test
    fun refusedForms() {
        val refused = listOf(
            "", " ", "3", "5s", "()", "|", SKIP + "\u6b64\u6b65\u9aa4", "\u8df3\u8fc7\u6559\u7a0b", "skip to content", "Skip all", "Skip intro", "skipped", "skips", "Don't skip",
            "$SKIP_AD$SKIP_AD", "Skip ads in 5 seconds", "Skip this ad now", "Skipping", "ship", "stop", "Close", "close ad", "$SKIP$SKIP", "next",
            // long text never matches, even when it holds the words
            "$SKIP " + "x".repeat(40), "Skip" + " ".repeat(40) + "3", "skip ".repeat(10),
        )
        for (text in refused) assertFalse("should refuse <$text>", SkipAd.builtinWord(text))
        assertFalse(SkipAd.builtinWord(null))
    }

    @Test
    fun theLengthLimitIsOnTheRawText() {
        assertTrue(SkipAd.builtinWord("skip" + " ".repeat(SkipRules.MAX_TEXT - 4)))
        assertFalse(SkipAd.builtinWord("skip" + " 3".repeat(20)))
    }

    @Test
    fun normalisation() {
        assertEquals("skip", SkipRules.normalize("Skip 3s"))
        assertEquals("skipads", SkipRules.normalize("SKIP ADS: 5"))
        assertEquals(SKIP, SkipRules.normalize("5 $SECOND$AFTER$SKIP"))
        assertEquals("ships", SkipRules.normalize("3 ships"))
        assertEquals("", SkipRules.normalize("12 34 (5)"))
    }

    // ---- The id rule ----

    @Test
    fun idRule() {
        assertTrue(SkipAd.skipId(node(id = "com.x:id/tv_skip", text = "x")))
        assertTrue(SkipAd.skipId(node(id = "com.x:id/SKIP_BUTTON", text = null, clickable = true)))
        assertTrue("has text, not clickable", SkipAd.skipId(node(id = "com.x:id/skip", text = "something", clickable = false)))
        assertTrue("has a description", SkipAd.skipId(node(id = "com.x:id/skip", desc = "label", clickable = false)))
        assertFalse("no text and not clickable", SkipAd.skipId(node(id = "com.x:id/skip", clickable = false)))
        assertFalse("no skip in the id", SkipAd.skipId(node(id = "com.x:id/close", text = "x")))
        assertFalse("no id", SkipAd.skipId(node(id = null, text = "x")))
        assertFalse("a long text", SkipAd.skipId(node(id = "com.x:id/skip", text = "x".repeat(40))))
    }

    // ---- Size and place ----

    @Test
    fun sizeAndPlace() {
        assertTrue(SkipAd.splashSize(Bounds(900, 100, 1040, 180), screen))
        assertFalse("not visible area: empty", SkipAd.splashSize(Bounds(10, 10, 10, 50), screen))
        assertFalse("outside the screen on the right", SkipAd.splashSize(Bounds(1000, 100, 1100, 180), screen))
        assertTrue("a few pixels over the edge", SkipAd.splashSize(Bounds(-2, 0, 138, 80), screen))
        assertFalse("far over the top", SkipAd.splashSize(Bounds(100, -40, 240, 40), screen))
        assertFalse("below the screen", SkipAd.splashSize(Bounds(100, 2350, 240, 2450), screen))
        // The area is at most a twelfth of the screen, and neither side is more than half the width.
        val twelfth = screen.area / 12
        assertTrue(SkipAd.splashSize(Bounds(0, 0, 500, (twelfth / 500).toInt()), screen))
        assertFalse(SkipAd.splashSize(Bounds(0, 0, 500, (twelfth / 500).toInt() + 5), screen))
        assertFalse("wider than half the screen", SkipAd.splashSize(Bounds(0, 0, 541, 100), screen))
        assertTrue("half the screen wide", SkipAd.splashSize(Bounds(0, 0, 540, 100), screen))
        assertFalse("taller than half the width", SkipAd.splashSize(Bounds(0, 0, 100, 541), screen))
        assertFalse("a full-screen node", SkipAd.splashSize(Bounds(0, 0, 1080, 2400), screen))
        assertFalse("an empty screen", SkipAd.splashSize(Bounds(0, 0, 10, 10), Screen(0, 0)))
    }

    @Test
    fun popupsMayBeBiggerButNotMoreThanAThird() {
        assertTrue(SkipAd.popupSize(Bounds(100, 1000, 980, 1300), screen))
        assertFalse("the splash rule would refuse it", SkipAd.splashSize(Bounds(100, 1000, 980, 1300), screen))
        val third = screen.area / 3
        assertTrue(SkipAd.popupSize(Bounds(0, 0, 1080, (third / 1080).toInt()), screen))
        assertFalse(SkipAd.popupSize(Bounds(0, 0, 1080, (third / 1080).toInt() + 10), screen))
        assertFalse("outside the screen", SkipAd.popupSize(Bounds(900, 100, 1200, 300), screen))
    }

    @Test
    fun maxAreaOnlyMakesTheLimitStricter() {
        assertEquals(1.0 / 12.0, SkipAd.areaLimit(rule()), 1e-9)
        assertEquals(0.02, SkipAd.areaLimit(rule(maxArea = 0.02)), 1e-9)
        assertEquals("a looser value has no effect", 1.0 / 12.0, SkipAd.areaLimit(rule(maxArea = 0.5)), 1e-9)
        assertEquals(1.0 / 3.0, SkipAd.areaLimit(rule(kind = RuleKind.POPUP)), 1e-9)
        assertEquals(0.1, SkipAd.areaLimit(rule(kind = RuleKind.POPUP, maxArea = 0.1)), 1e-9)
        assertEquals(1.0 / 3.0, SkipAd.areaLimit(rule(kind = RuleKind.POPUP, maxArea = 0.9)), 1e-9)
        val chip = Bounds(900, 100, 1040, 180) // 140 x 80
        assertTrue(SkipAd.splashMatches(rule(texts = listOf("Skip")), node(text = "Skip", bounds = chip), screen))
        assertFalse(SkipAd.splashMatches(rule(texts = listOf("Skip"), maxArea = 0.001), node(text = "Skip", bounds = chip), screen))
    }

    // ---- The built-in rule on a node ----

    @Test
    fun builtinRuleOnNodes() {
        val builtin = SkipRule.BUILTIN
        assertTrue(SkipAd.splashMatches(builtin, node(text = "$SKIP 3"), screen))
        assertTrue(SkipAd.splashMatches(builtin, node(text = null, desc = "Skip Ad"), screen))
        assertTrue(SkipAd.splashMatches(builtin, node(text = "x", id = "a:id/btn_skip"), screen))
        assertFalse("not visible", SkipAd.splashMatches(builtin, node(text = SKIP, visible = false), screen))
        assertFalse("editable", SkipAd.splashMatches(builtin, node(text = SKIP, editable = true), screen))
        assertFalse("too big", SkipAd.splashMatches(builtin, node(text = SKIP, bounds = Bounds(0, 0, 1080, 1200)), screen))
        assertFalse("outside", SkipAd.splashMatches(builtin, node(text = SKIP, bounds = Bounds(1000, 100, 1200, 180)), screen))
        assertFalse("another text", SkipAd.splashMatches(builtin, node(text = "Continue"), screen))
        assertFalse("a long text", SkipAd.splashMatches(builtin, node(text = "$SKIP " + "x".repeat(40)), screen))
        assertFalse("the id says skip but the node is an empty, unclickable view", SkipAd.splashMatches(builtin, node(id = "a:id/skip", clickable = false), screen))
    }

    @Test
    fun customSplashRules() {
        val byText = rule(texts = listOf("Close ad", "$SKIP_AD"))
        assertTrue(SkipAd.splashMatches(byText, node(text = "CLOSE AD 5"), screen))
        assertTrue(SkipAd.splashMatches(byText, node(text = "$SKIP_AD (3)"), screen))
        assertFalse(SkipAd.splashMatches(byText, node(text = "Close"), screen))
        assertFalse("a text rule does not read the description", SkipAd.splashMatches(byText, node(desc = "Close ad"), screen))
        val byDesc = rule(descs = listOf("Dismiss"))
        assertTrue(SkipAd.splashMatches(byDesc, node(desc = "dismiss 2s"), screen))
        assertFalse(SkipAd.splashMatches(byDesc, node(text = "Dismiss"), screen))
        val byId = rule(viewIds = listOf("Splash_Skip"))
        assertTrue(SkipAd.splashMatches(byId, node(id = "com.a:id/ad_splash_skip_btn", clickable = false), screen))
        assertFalse(SkipAd.splashMatches(byId, node(id = "com.a:id/other"), screen))
        val byRegex = rule(regex = "^skip( ad)?\\s*\\d*$")
        assertTrue(SkipAd.splashMatches(byRegex, node(text = "Skip ad 3"), screen))
        assertFalse(SkipAd.splashMatches(byRegex, node(text = "Skip the ad"), screen))
        assertFalse("the checks of size and visibility always apply", SkipAd.splashMatches(byText, node(text = "Close ad", visible = false), screen))
        assertFalse(SkipAd.splashMatches(byText, node(text = "Close ad", editable = true), screen))
    }

    @Test
    fun aRunawayRegexIsStopped() {
        val evil = Regex("(a+)+$", RegexOption.IGNORE_CASE)
        val started = System.nanoTime()
        assertFalse(SkipRules.regexMatches(evil, "a".repeat(40) + "!"))
        assertTrue("stopped quickly", (System.nanoTime() - started) / 1_000_000 < 2000)
        assertTrue(SkipRules.regexMatches(Regex("skip", RegexOption.IGNORE_CASE), "Please SKIP"))
        assertFalse("longer than 64 characters", SkipRules.regexMatches(Regex("a"), "a".repeat(65)))
    }

    // ---- The tap ----

    @Test
    fun clickTarget() {
        assertEquals(0, SkipAd.clickTarget(listOf(true)))
        assertEquals(0, SkipAd.clickTarget(listOf(true, true)))
        assertEquals(1, SkipAd.clickTarget(listOf(false, true, true)))
        assertEquals(3, SkipAd.clickTarget(listOf(false, false, false, true)))
        assertNull("four levels up is too far", SkipAd.clickTarget(listOf(false, false, false, false, true)))
        assertNull(SkipAd.clickTarget(listOf(false, false)))
        assertNull(SkipAd.clickTarget(emptyList()))
    }

    // ---- When: the window ----

    @Test
    fun aWindowOpensWhenANewPackageComesToTheForeground() {
        val windows = SkipAd.Windows()
        assertNull(windows.state("com.a.app", 0))
        assertTrue(windows.enter("com.a.app", 1000))
        assertEquals(SkipAd.WindowState(0, 0), windows.state("com.a.app", 1000))
        assertEquals(SkipAd.WindowState(5000, 0), windows.state("com.a.app", 6000))
        assertFalse("the same package again (another screen of it) is no new window", windows.enter("com.a.app", 3000))
        assertEquals(SkipAd.WindowState(5000, 0), windows.state("com.a.app", 6000))
        assertNull("another package is not in front", windows.state("com.b.app", 6000))
    }

    @Test
    fun theWindowEndsAndATapIsCounted() {
        val windows = SkipAd.Windows()
        windows.enter("com.a.app", 0)
        windows.tapped("com.a.app")
        assertEquals(1, windows.state("com.a.app", 100)?.taps)
        assertNotNull(windows.state("com.a.app", SkipAd.WINDOW_MAX_MS - 1))
        assertNull(windows.state("com.a.app", SkipAd.WINDOW_MAX_MS))
        assertNull("the clock went back", windows.state("com.a.app", -5))
    }

    @Test
    fun aReturnWithinAShortTimeDoesNotReopenTheWindow() {
        val windows = SkipAd.Windows()
        windows.enter("com.a.app", 0)
        windows.tapped("com.a.app")
        assertTrue(windows.enter("com.b.app", 3000)) // a permission dialog of another package
        assertFalse("back after 5 seconds: the same window, with its tap", windows.enter("com.a.app", 8000))
        assertEquals(SkipAd.WindowState(8000, 1), windows.state("com.a.app", 8000))
        assertTrue(windows.enter("com.c.app", 9000))
        assertTrue("back after 20 seconds: a new window", windows.enter("com.a.app", 9000 + SkipAd.REOPEN_GAP_MS))
        assertEquals(SkipAd.WindowState(0, 0), windows.state("com.a.app", 9000 + SkipAd.REOPEN_GAP_MS))
    }

    @Test
    fun theBuiltinRuleActsOnceInEightSeconds() {
        val builtin = SkipRule.BUILTIN
        val custom = rule(windowS = 20, maxTaps = 2)
        val both = listOf(builtin, custom)
        assertEquals(emptyList<SkipRule>(), SkipAd.eligible(both, null))
        assertEquals(both, SkipAd.eligible(both, SkipAd.WindowState(0, 0)))
        assertEquals(both, SkipAd.eligible(both, SkipAd.WindowState(7999, 0)))
        assertEquals(listOf(custom), SkipAd.eligible(both, SkipAd.WindowState(8000, 0)))
        assertEquals("one tap used up the built-in rule, the custom one may tap again", listOf(custom), SkipAd.eligible(both, SkipAd.WindowState(1000, 1)))
        assertEquals(emptyList<SkipRule>(), SkipAd.eligible(both, SkipAd.WindowState(1000, 2)))
        assertEquals(emptyList<SkipRule>(), SkipAd.eligible(both, SkipAd.WindowState(20000, 0)))
    }

    // ---- Which apps ----

    @Test
    fun appsThatAreNeverTouched() {
        val policy = SkipAd.Policy("local.tagent.android", setOf("com.miui.home", "com.sec.android.app.launcher"), setOf("com.google.android.inputmethod.latin"))
        for (name in listOf(
            "local.tagent.android", "com.android.systemui", "com.miui.home", "com.sec.android.app.launcher", "com.google.android.inputmethod.latin", "com.android.settings",
            "com.android.settings.intelligence", "com.android.packageinstaller", "com.google.android.packageinstaller", "com.android.permissioncontroller",
            "com.google.android.permissioncontroller", "com.vendor.permissioncontroller", "com.vendor.packageinstaller", "android",
        )) assertTrue("never act in $name", policy.neverAct(name))
        for (name in listOf("com.example.app", "com.tencent.mm", "tv.example.video", "com.settingsfriend.app")) assertFalse("may act in $name", policy.neverAct(name))
        assertTrue(policy.overlay("com.android.systemui"))
        assertTrue(policy.overlay("com.google.android.inputmethod.latin"))
        assertFalse("a launcher is a real app coming to the foreground", policy.overlay("com.miui.home"))
        assertFalse(policy.overlay("com.example.app"))
    }

    // ---- How often ----

    @Test
    fun scansAreThrottled() {
        val throttle = SkipAd.ScanThrottle(200)
        assertEquals(0, throttle.delay(1000))
        assertEquals(150, throttle.delay(1050))
        assertEquals(1, throttle.delay(1199))
        assertEquals(0, throttle.delay(1200))
        assertEquals(0, throttle.delay(100))
        throttle.reset()
        assertEquals(0, throttle.delay(110))
    }

    @Test
    fun aScanLooksAtFourHundredNodes() {
        val budget = SkipAd.NodeBudget()
        var taken = 0
        while (budget.take()) taken += 1
        assertEquals(400, taken)
        assertTrue(budget.exhausted)
        assertEquals(3, SkipAd.NodeBudget(3).let { b -> generateSequence { if (b.take()) 1 else null }.count() })
    }

    // ---- Pop-ups ----

    private class FakeFinder(val nodes: List<SkipNode>) : SkipAd.Finder<SkipNode> {
        override fun byText(text: String) = nodes.filter { SkipAd.popupTextMatches(it, text) }
        override fun byId(name: String) = nodes.filter { SkipAd.popupIdMatches(it, name) }
        override fun describe(node: SkipNode) = node
    }

    private fun popup(triggers: List<Target>, click: Target? = null, back: Boolean = false, maxArea: Double? = null) = SkipRule(
        id = "p", kind = RuleKind.POPUP, app = "com.a.app", appHash = null, activity = null, enabled = true, maxArea = maxArea, triggers = triggers, click = click, back = back,
    )

    private fun decide(rule: SkipRule, vararg nodes: SkipNode) = SkipAd.decidePopup(rule, FakeFinder(nodes.toList()), screen)

    private val button = Bounds(300, 1500, 780, 1620)

    @Test
    fun aPopupTextIsAPartOfTheTextOrTheDescriptionWithoutCase() {
        assertTrue(SkipAd.popupTextMatches(node(text = "A new version is available"), "NEW VERSION"))
        assertTrue(SkipAd.popupTextMatches(node(desc = "Close this window"), "close"))
        assertTrue(SkipAd.popupTextMatches(node(text = "| Skip"), "| skip"))
        assertFalse(SkipAd.popupTextMatches(node(text = "Later"), "now"))
        assertFalse(SkipAd.popupTextMatches(node(text = "anything"), " "))
        assertFalse(SkipAd.popupTextMatches(node(), "x"))
    }

    @Test
    fun aPopupIdIsTheEndOfTheViewId() {
        assertTrue(SkipAd.popupIdMatches(node(id = "com.a.app:id/close_btn"), "close_btn"))
        assertFalse("a part of the name is not the name", SkipAd.popupIdMatches(node(id = "com.a.app:id/my_close_btn"), "close_btn"))
        assertFalse("case matters in ids", SkipAd.popupIdMatches(node(id = "com.a.app:id/Close_btn"), "close_btn"))
        assertTrue(SkipAd.popupIdMatches(node(id = "com.a.app:id/close_btn"), "com.a.app:id/close_btn"))
        assertFalse(SkipAd.popupIdMatches(node(id = null), "close_btn"))
    }

    @Test
    fun aPopupRuleNeedsEveryTriggerOnScreen() {
        val close = node(text = "Later", id = "a:id/later", bounds = button)
        val title = node(text = "Update available", bounds = Bounds(0, 800, 1080, 900))
        val rule = popup(listOf(Target("update", null), Target(null, "later")), click = Target("later", null))
        val tapped = decide(rule, title, close)
        assertTrue(tapped is SkipAd.PopupDecision.Tap<*>)
        assertEquals(close, (tapped as SkipAd.PopupDecision.Tap<SkipNode>).node)
        assertTrue("a trigger is missing", decide(rule, close) is SkipAd.PopupDecision.None)
        assertTrue("a trigger that is not visible does not count", decide(rule, title.copy(visible = false), close) is SkipAd.PopupDecision.None)
        assertTrue("a text-or-id target: the id alone is enough", decide(popup(listOf(Target("zzz", "later")), click = Target("later", null)), close) is SkipAd.PopupDecision.Tap<*>)
    }

    @Test
    fun aPopupRuleCanPressBack() {
        val rule = popup(listOf(Target("Rate us", null)), back = true)
        assertTrue(decide(rule, node(text = "Please rate us now", bounds = Bounds(0, 0, 50, 50))) is SkipAd.PopupDecision.Back)
        assertTrue(decide(rule, node(text = "Other")) is SkipAd.PopupDecision.None)
    }

    @Test
    fun theClickTargetOfAPopupMustBeSafeToTap() {
        val trigger = node(text = "Notice", bounds = Bounds(0, 0, 100, 100))
        val rule = popup(listOf(Target("Notice", null)), click = Target("Later", null))
        assertTrue(decide(rule, trigger, node(text = "Later", bounds = button)) is SkipAd.PopupDecision.Tap<*>)
        assertTrue("not visible", decide(rule, trigger, node(text = "Later", bounds = button, visible = false)) is SkipAd.PopupDecision.None)
        assertTrue("editable", decide(rule, trigger, node(text = "Later", bounds = button, editable = true)) is SkipAd.PopupDecision.None)
        assertTrue("bigger than a third of the screen", decide(rule, trigger, node(text = "Later", bounds = Bounds(0, 0, 1080, 1000))) is SkipAd.PopupDecision.None)
        assertTrue("outside the screen", decide(rule, trigger, node(text = "Later", bounds = Bounds(800, 1500, 1300, 1620))) is SkipAd.PopupDecision.None)
        assertTrue("a smaller max_area", decide(popup(listOf(Target("Notice", null)), click = Target("Later", null), maxArea = 0.01), trigger, node(text = "Later", bounds = button)) is SkipAd.PopupDecision.None)
        val second = node(text = "Later too", bounds = Bounds(300, 1700, 780, 1800))
        val pick = decide(rule, trigger, node(text = "Later", bounds = Bounds(0, 0, 1080, 1000)), second)
        assertEquals("the first node that may be tapped", second, (pick as SkipAd.PopupDecision.Tap<SkipNode>).node)
    }

    // ---- Pop-ups: how often ----

    @Test
    fun aRuleFiresAtMostItsTimesPerScreen() {
        val limiter = SkipAd.PopupLimiter()
        assertTrue(limiter.allow("com.a.app", "p", 2, false, 1000))
        limiter.record("com.a.app", "p", false, 1000)
        assertFalse("500 ms between actions", limiter.allow("com.a.app", "p", 2, false, 1400))
        assertTrue(limiter.allow("com.a.app", "p", 2, false, 1500))
        limiter.record("com.a.app", "p", false, 1500)
        assertFalse("twice is all", limiter.allow("com.a.app", "p", 2, false, 5000))
        assertTrue("another rule of the app", limiter.allow("com.a.app", "q", 1, false, 5000))
        limiter.screenChanged("com.a.app")
        assertTrue("a new screen", limiter.allow("com.a.app", "p", 2, false, 5000))
        assertTrue("another app has its own", limiter.allow("com.b.app", "p", 1, false, 1500))
    }

    @Test
    fun oneActionPerHalfSecondPerApp() {
        val limiter = SkipAd.PopupLimiter()
        limiter.record("com.a.app", "p", false, 10_000)
        assertFalse(limiter.allow("com.a.app", "q", 1, false, 10_499))
        assertTrue(limiter.allow("com.a.app", "q", 1, false, 10_500))
        assertTrue(limiter.allow("com.b.app", "q", 1, false, 10_100))
        assertTrue("the clock went back", limiter.allow("com.a.app", "q", 1, false, 5_000))
    }

    @Test
    fun backAtMostThreeTimesAMinuteAndNeverTwiceWithinTwoSeconds() {
        val limiter = SkipAd.PopupLimiter()
        val app = "com.a.app"
        assertTrue(limiter.allow(app, "b1", 10, true, 0))
        limiter.record(app, "b1", true, 0)
        assertFalse("two seconds", limiter.allow(app, "b2", 10, true, 1999))
        assertTrue(limiter.allow(app, "b2", 10, true, 2000))
        limiter.record(app, "b2", true, 2000)
        assertTrue(limiter.allow(app, "b3", 10, true, 4000))
        limiter.record(app, "b3", true, 4000)
        assertFalse("a fourth Back within the minute", limiter.allow(app, "b4", 10, true, 8000))
        assertTrue("a tap is not a Back", limiter.allow(app, "b4", 10, false, 8000))
        assertFalse("59 seconds after the first", limiter.allow(app, "b4", 10, true, 59_999))
        assertTrue("a minute after the first", limiter.allow(app, "b4", 10, true, 60_000))
        assertTrue("another app", limiter.allow("com.b.app", "b1", 10, true, 8000))
    }

    // ---- Apps by the hash of their package name ----

    @Test
    fun theHashOfAPackageNameIsJavasHashCode() {
        // The same pairs the engine's test computes with its own javaHash (test/skip-rules.test.js): a negative one and a positive one.
        assertEquals(718974640, "com.example.app".hashCode())
        assertEquals(-973170826, "com.tencent.mm".hashCode())
        assertEquals(-542061601, "com.example.other".hashCode())
        assertEquals(256457446, "com.android.chrome".hashCode())
        val rule = SkipRule("h", RuleKind.POPUP, null, -973170826, null, true, null, triggers = listOf(Target("x", null)), back = true)
        assertTrue(rule.appliesTo("com.tencent.mm", "com.tencent.mm".hashCode()))
        assertFalse(rule.appliesTo("com.example.app", "com.example.app".hashCode()))
    }

    // ---- Events on demand ----

    @Test
    fun atRestOnlyWindowChangesAreAskedFor() {
        // No app in front with rules, or the window of the app in front is over: no content changes.
        assertEquals(SkipAd.EventNeed(false, null), SkipAd.eventNeed(emptyList(), emptyList(), null))
        assertEquals(SkipAd.EventNeed(false, null), SkipAd.eventNeed(listOf(SkipRule.BUILTIN), emptyList(), null))
        assertEquals(SkipAd.EventNeed(false, null), SkipAd.eventNeed(emptyList(), emptyList(), SkipAd.WindowState(0, 0)))
        assertEquals("the builtin window is over after 8 s", SkipAd.EventNeed(false, null), SkipAd.eventNeed(listOf(SkipRule.BUILTIN), emptyList(), SkipAd.WindowState(8_000, 0)))
    }

    @Test
    fun contentChangesForTheLengthOfTheSplashWindow() {
        assertEquals(SkipAd.EventNeed(true, 8_000), SkipAd.eventNeed(listOf(SkipRule.BUILTIN), emptyList(), SkipAd.WindowState(0, 0)))
        assertEquals(SkipAd.EventNeed(true, 5_000), SkipAd.eventNeed(listOf(SkipRule.BUILTIN), emptyList(), SkipAd.WindowState(3_000, 0)))
        // A rule of the app with a 20 s window keeps them for 20 s; the longest open window counts.
        val long = rule(windowS = 20)
        assertEquals(SkipAd.EventNeed(true, 19_000), SkipAd.eventNeed(listOf(SkipRule.BUILTIN, long), emptyList(), SkipAd.WindowState(1_000, 0)))
        assertEquals(SkipAd.EventNeed(true, 10_000), SkipAd.eventNeed(listOf(SkipRule.BUILTIN, long), emptyList(), SkipAd.WindowState(10_000, 0)))
        // Once the taps are used up the window is closed for good: dropped at once.
        assertEquals(SkipAd.EventNeed(false, null), SkipAd.eventNeed(listOf(SkipRule.BUILTIN, long), emptyList(), SkipAd.WindowState(1_000, 1)))
    }

    @Test
    fun anAppWithPopupRulesHasThemWhileItIsInFront() {
        val rule = popup(listOf(Target("Later", null)), click = Target("Later", null))
        assertEquals(SkipAd.EventNeed(true, null), SkipAd.eventNeed(emptyList(), listOf(rule), SkipAd.WindowState(0, 0)))
        assertEquals("after its 30 s window too", SkipAd.EventNeed(true, null), SkipAd.eventNeed(listOf(SkipRule.BUILTIN), listOf(rule), null))
    }

    @Test
    fun theEventNeedFollowsTheWindowsOfTheRealSequence() {
        // An app comes to the front (a window opens), another one 10 s later, the first again after 5 s (the same window), then 40 s later.
        val windows = SkipAd.Windows()
        val splash = listOf(SkipRule.BUILTIN)
        fun need(pkg: String, now: Long) = SkipAd.eventNeed(splash, emptyList(), windows.state(pkg, now))
        windows.enter("com.example.news", 0)
        assertTrue(need("com.example.news", 0).content)
        assertFalse(need("com.example.news", 8_000).content)
        windows.enter("com.example.mail", 10_000)
        assertTrue(need("com.example.mail", 10_000).content)
        windows.enter("com.example.news", 15_000)
        assertFalse("back within 20 s: no new window", need("com.example.news", 15_000).content)
        windows.enter("com.example.mail", 16_000)
        windows.enter("com.example.news", 60_000)
        assertTrue("a new window after a long time away", need("com.example.news", 60_000).content)
    }
}
