package local.tagent.android.core

// The pure rules of "Skipping splash ads and pop-ups" ("Skipping splash ads and pop-ups" in docs/design/android-skip-ads.md): what a skip button is, which
// nodes a pop-up rule may tap, when the service may act and how often. No android.* import: the service (SkipAdService.kt) turns an accessibility node
// into a [SkipNode] and carries out the decision; everything that can be a function is here, with tests (SkipAdTest.kt).

/** A rectangle in screen pixels. */
data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Int get() = right - left
    val height: Int get() = bottom - top
    val area: Long get() = width.toLong() * height.toLong()
    val centerX: Int get() = (left + right) / 2
    val centerY: Int get() = (top + bottom) / 2
}

data class Screen(val width: Int, val height: Int) {
    val area: Long get() = width.toLong() * height.toLong()
}

/** What the rules look at of one node: nothing else of the screen is read. */
data class SkipNode(
    val text: String?,
    val desc: String?,
    val id: String?,
    val clickable: Boolean,
    val editable: Boolean,
    val bounds: Bounds,
    val visible: Boolean,
)

object SkipAd {
    /** The window after a package comes to the foreground in which the built-in rule acts. */
    const val WINDOW_MS = 8_000L
    /** Scans of one window are at least this far apart (events arrive in bursts). */
    const val SCAN_INTERVAL_MS = 200L
    /** A scan looks at this many nodes at most, and not deeper than [MAX_DEPTH] levels. */
    const val NODE_BUDGET = 400
    const val MAX_DEPTH = 24
    /** A click goes to the node or to an ancestor at most this many levels up. */
    const val MAX_CLIMB = 3
    /** A return to the same package within this time after it left does not open a new window. */
    const val REOPEN_GAP_MS = 20_000L
    /** The most a splash rule's window can be (the rule files allow 30 seconds). */
    const val WINDOW_MAX_MS = 30_000L
    /** A node inside the screen may reach this far over its edge (the status bar, a rounded corner). */
    const val EDGE_SLOP_PX = 4

    /** A splash button is at most this share of the screen's area, and neither side more than half the screen's width. */
    const val SPLASH_AREA = 1.0 / 12.0
    /** A pop-up button (bigger than a skip chip) is at most this share of the screen's area. */
    const val POPUP_AREA = 1.0 / 3.0

    /** Pop-up rules: at most one action per app in this time, Back at most 3 times a minute and never twice within 2 seconds. */
    const val POPUP_GAP_MS = 500L
    const val BACK_GAP_MS = 2_000L
    const val BACK_PER_MINUTE = 3
    const val MINUTE_MS = 60_000L

    /** The built-in words, normalised: the Chinese words for "skip", "skip ad" and "close ad", and "skip", "skip ad", "skip ads". Written with escapes. */
    val BUILTIN_WORDS: Set<String> = setOf("\u8df3\u8fc7", "\u8df3\u8fc7\u5e7f\u544a", "\u5173\u95ed\u5e7f\u544a", "skip", "skipad", "skipads").map { SkipRules.normalize(it) }.toSet()

    // ---- Texts ----

    /** Whether a text (or a description) is one of the built-in words once countdowns, digits and punctuation are gone; a long text never is. */
    fun builtinWord(text: String?): Boolean {
        val trimmed = text?.trim() ?: return false
        if (trimmed.isEmpty() || trimmed.length > SkipRules.MAX_TEXT) return false
        return SkipRules.normalize(trimmed) in BUILTIN_WORDS
    }

    /** The built-in id rule: the view id name has "skip" in it, and the node can be clicked or has a (short) text. */
    fun skipId(node: SkipNode): Boolean {
        val id = node.id ?: return false
        if (!id.lowercase().contains("skip")) return false
        val label = node.text?.trim().orEmpty().ifEmpty { node.desc?.trim().orEmpty() }
        if (label.length > SkipRules.MAX_TEXT) return false
        return node.clickable || label.isNotEmpty()
    }

    // ---- Where and how big ----

    fun insideScreen(bounds: Bounds, screen: Screen): Boolean =
        bounds.width > 0 && bounds.height > 0 && bounds.left >= -EDGE_SLOP_PX && bounds.top >= -EDGE_SLOP_PX &&
            bounds.right <= screen.width + EDGE_SLOP_PX && bounds.bottom <= screen.height + EDGE_SLOP_PX

    /** The share of the screen a rule may take: its `max_area` can only make the kind's own limit smaller. */
    fun areaLimit(rule: SkipRule): Double {
        val own = if (rule.kind == RuleKind.POPUP) POPUP_AREA else SPLASH_AREA
        return minOf(rule.maxArea ?: own, own)
    }

    /** A splash button: small (area and sides) and inside the screen. */
    fun splashSize(bounds: Bounds, screen: Screen, fraction: Double = SPLASH_AREA): Boolean =
        insideScreen(bounds, screen) && screen.area > 0 && bounds.area <= screen.area * fraction &&
            bounds.width <= screen.width / 2 && bounds.height <= screen.width / 2

    /** A pop-up button: inside the screen and at most a third of it (or less, by the rule's `max_area`). */
    fun popupSize(bounds: Bounds, screen: Screen, fraction: Double = POPUP_AREA): Boolean =
        insideScreen(bounds, screen) && screen.area > 0 && bounds.area <= screen.area * fraction

    fun sizeOk(rule: SkipRule, bounds: Bounds, screen: Screen): Boolean =
        if (rule.kind == RuleKind.POPUP) popupSize(bounds, screen, areaLimit(rule)) else splashSize(bounds, screen, areaLimit(rule))

    // ---- Splash ----

    /**
     * Whether `node` is the skip button of this splash rule. Always: visible, not editable, small and inside the screen. The built-in rule: its words in the
     * text or the description, or the id rule. A custom rule: one of its texts or descriptions (after the same normalisation), its regular expression on
     * the text, or one of its view id parts in the node's id (all case-insensitive).
     */
    fun splashMatches(rule: SkipRule, node: SkipNode, screen: Screen): Boolean {
        if (!node.visible || node.editable || !sizeOk(rule, node.bounds, screen)) return false
        if (rule.builtin) return builtinWord(node.text) || builtinWord(node.desc) || skipId(node)
        val text = node.text?.trim().orEmpty()
        val desc = node.desc?.trim().orEmpty()
        if (rule.texts.isNotEmpty() && text.isNotEmpty() && text.length <= SkipRules.MAX_TEXT && SkipRules.normalize(text) in rule.texts) return true
        if (rule.descs.isNotEmpty() && desc.isNotEmpty() && desc.length <= SkipRules.MAX_TEXT && SkipRules.normalize(desc) in rule.descs) return true
        val regex = rule.regex
        if (regex != null && text.isNotEmpty() && SkipRules.regexMatches(regex, text)) return true
        val id = node.id?.lowercase()
        if (id != null && rule.viewIds.any { id.contains(it) }) return true
        return false
    }

    // ---- Pop-ups ----

    /** What `findAccessibilityNodeInfosByText` finds, written down so that the check is ours too: a case-insensitive part of the text or the description. */
    fun popupTextMatches(node: SkipNode, wanted: String): Boolean {
        val needle = wanted.trim().lowercase()
        if (needle.isEmpty()) return false
        return node.text?.lowercase()?.contains(needle) == true || node.desc?.lowercase()?.contains(needle) == true
    }

    /** A view id name matches a node whose id ends with `:id/<name>` (a name that has a "/" in it must be the whole id after the package). */
    fun popupIdMatches(node: SkipNode, wanted: String): Boolean {
        val id = node.id ?: return false
        val name = wanted.trim()
        if (name.isEmpty()) return false
        return if (name.contains('/')) id.endsWith(name) else id.endsWith(":id/$name")
    }

    /** Whether a trigger or target matches the node (its text or its view id; either one). */
    fun targetMatches(target: Target, node: SkipNode): Boolean =
        (target.text != null && popupTextMatches(node, target.text)) || (target.viewId != null && popupIdMatches(node, target.viewId))

    /** A node a pop-up rule may tap: visible, not editable, inside the screen and not bigger than the rule's share of it. */
    fun popupTapOk(rule: SkipRule, node: SkipNode, screen: Screen): Boolean = node.visible && !node.editable && sizeOk(rule, node.bounds, screen)

    /** Finds nodes the way the platform does; the service implements it with `findAccessibilityNodeInfosByText` and `...ByViewId`, a test with a list. */
    interface Finder<N> {
        fun byText(text: String): List<N>
        fun byId(name: String): List<N>
        fun describe(node: N): SkipNode
    }

    sealed class PopupDecision<out N> {
        object None : PopupDecision<Nothing>()
        object Back : PopupDecision<Nothing>()
        class Tap<N>(val node: N) : PopupDecision<N>()
    }

    private fun <N> found(target: Target, finder: Finder<N>): List<N> {
        val list = ArrayList<N>()
        if (target.text != null) for (node in finder.byText(target.text)) if (targetMatches(target, finder.describe(node))) list.add(node)
        if (target.viewId != null) for (node in finder.byId(target.viewId)) if (targetMatches(target, finder.describe(node))) list.add(node)
        return list
    }

    /**
     * What a pop-up rule wants now: every trigger must be on screen (a visible node of each), then the click: Back, or the first node of the click target that
     * may be tapped. [PopupDecision.None] when a trigger is missing or no target may be tapped.
     */
    fun <N> decidePopup(rule: SkipRule, finder: Finder<N>, screen: Screen): PopupDecision<N> {
        for (trigger in rule.triggers) {
            if (found(trigger, finder).none { finder.describe(it).visible }) return PopupDecision.None
        }
        if (rule.back) return PopupDecision.Back
        val target = rule.click ?: return PopupDecision.None
        val node = found(target, finder).firstOrNull { popupTapOk(rule, finder.describe(it), screen) } ?: return PopupDecision.None
        return PopupDecision.Tap(node)
    }

    // ---- The tap ----

    /**
     * Which node of [node, parent, grandparent, ...] to click: the first one that can be clicked (and, for the ancestors, is small enough that clicking it is
     * not clicking the whole ad). `usable[0]` is the node itself; at most [MAX_CLIMB] ancestors are looked at. Null: no click, use a gesture at the node's place.
     */
    fun clickTarget(usable: List<Boolean>): Int? {
        for (level in 0..minOf(MAX_CLIMB, usable.size - 1)) if (usable[level]) return level
        return null
    }

    // ---- Which apps ----

    /** Where the service never acts, and which windows it does not count as an app coming to the foreground. */
    class Policy(private val own: String, home: Set<String>, inputMethods: Set<String>) {
        private val never: Set<String> = home + inputMethods + own + FIXED
        private val overlays: Set<String> = inputMethods + OVERLAYS

        /** The T-Agent app itself, System UI, the launcher, input methods, Settings, the package installer and the permission controller. */
        fun neverAct(packageName: String): Boolean =
            packageName in never || SUFFIXES.any { packageName.endsWith(it) } || packageName.startsWith("com.android.settings") || packageName == own

        /** The keyboard, the notification shade and the system's own dialogs come over an app: they are not that app leaving the foreground. */
        fun overlay(packageName: String): Boolean = packageName in overlays

        companion object {
            private val OVERLAYS = setOf("com.android.systemui", "android")
            private val FIXED = OVERLAYS + setOf(
                "com.android.settings", "com.android.packageinstaller", "com.google.android.packageinstaller", "com.android.permissioncontroller",
                "com.google.android.permissioncontroller", "com.samsung.android.packageinstaller", "com.miui.packageinstaller", "com.android.settings.intelligence",
            )
            private val SUFFIXES = listOf(".permissioncontroller", ".packageinstaller")
        }
    }

    // ---- When ----

    /** What a window holds at a moment: the time since the package came to the foreground and the taps done in it. */
    data class WindowState(val elapsedMs: Long, val taps: Int)

    /**
     * The windows after a package comes to the foreground. `enter` opens a window for a new package; a package that comes back within [REOPEN_GAP_MS] of leaving
     * keeps the window it had (so a permission dialog or the share sheet over the app does not give it a second window), and the same package again (another
     * screen of it) is no new window either. Time is injected.
     */
    class Windows {
        private class Entry(var start: Long, var taps: Int, var left: Long?)

        private val entries = LinkedHashMap<String, Entry>()
        var current: String? = null
            private set

        /** The package came to the foreground (a window of it appeared). True when this opened a new window. */
        fun enter(packageName: String, now: Long): Boolean {
            if (packageName == current) return false
            current?.let { entries[it]?.left = now }
            current = packageName
            val entry = entries[packageName]
            val left = entry?.left
            if (entry != null && left != null && now >= left && now - left < REOPEN_GAP_MS) {
                entry.left = null
                return false
            }
            entries.remove(packageName)
            entries[packageName] = Entry(now, 0, null)
            while (entries.size > MAX_ENTRIES) entries.remove(entries.keys.first())
            return true
        }

        /** The window of the package in the foreground, or null: another package is in front, it is older than 30 seconds, or the clock went back. */
        fun state(packageName: String, now: Long): WindowState? {
            if (packageName != current) return null
            val entry = entries[packageName] ?: return null
            val elapsed = now - entry.start
            if (elapsed < 0 || elapsed >= WINDOW_MAX_MS) return null
            return WindowState(elapsed, entry.taps)
        }

        fun tapped(packageName: String) {
            entries[packageName]?.let { it.taps += 1 }
        }

        companion object {
            private const val MAX_ENTRIES = 32
        }
    }

    /** The splash rules that may still act in a window: their own window is not over and their taps are not used up. */
    fun eligible(rules: List<SkipRule>, state: WindowState?): List<SkipRule> {
        if (state == null) return emptyList()
        return rules.filter { rule ->
            val windowMs = if (rule.builtin) WINDOW_MS else rule.windowS * 1000L
            state.elapsedMs < windowMs && state.taps < rule.maxTaps
        }
    }

    /**
     * Which accessibility events the service asks for now ("Events on demand" in docs/design/android-skip-ads.md). At rest only window state changes (an app
     * or a screen came to the front): Android then sends none of the many content changes of every app to the process. Content changes are asked for while
     * they can matter: while a splash rule of the app in front may still act (its window is open and its taps are not used up), and the whole time an app
     * with pop-up rules for this screen is in front ([popups] are those of the app in front; they act after its 30 s window too). [state] is the window of
     * the app in front ([Windows.state]). [recheckInMs] is when the splash window ends (then the service asks again); null when nothing ends by time.
     */
    data class EventNeed(val content: Boolean, val recheckInMs: Long?)

    fun eventNeed(splash: List<SkipRule>, popups: List<SkipRule>, state: WindowState?): EventNeed {
        if (popups.isNotEmpty()) return EventNeed(true, null)
        val open = eligible(splash, state)
        if (open.isEmpty() || state == null) return EventNeed(false, null)
        val end = open.maxOf { if (it.builtin) WINDOW_MS else it.windowS * 1000L }
        return EventNeed(true, (end - state.elapsedMs).coerceAtLeast(0L))
    }

    /** At most one scan per [SCAN_INTERVAL_MS]: `delay` is 0 when a scan may run now (and counts it), else the time to wait for the next one. */
    class ScanThrottle(private val interval: Long = SCAN_INTERVAL_MS) {
        private var last: Long? = null

        fun delay(now: Long): Long {
            val before = last
            if (before == null || now < before || now - before >= interval) {
                last = now
                return 0
            }
            return interval - (now - before)
        }

        fun reset() {
            last = null
        }
    }

    /** The count of nodes a scan may still look at. */
    class NodeBudget(private var left: Int = NODE_BUDGET) {
        fun take(): Boolean = if (left > 0) { left -= 1; true } else false
        val exhausted: Boolean get() = left <= 0
    }

    /**
     * How often pop-up rules may act, per app: at most one action in [POPUP_GAP_MS]; Back at most [BACK_PER_MINUTE] times a minute and never twice within
     * [BACK_GAP_MS]; and one rule at most `times` per screen (a window change resets it). `allow` asks, `record` counts an action that was done.
     */
    class PopupLimiter {
        private class App {
            var lastAction: Long? = null
            var lastBack: Long? = null
            val backs = ArrayList<Long>()
            val fired = HashMap<String, Int>()
        }

        private val apps = HashMap<String, App>()

        private fun app(packageName: String): App {
            if (apps.size >= MAX_APPS && packageName !in apps) apps.clear()
            return apps.getOrPut(packageName) { App() }
        }

        /** The screen of the app changed (a window of it appeared): its rules may fire again. */
        fun screenChanged(packageName: String) {
            apps[packageName]?.fired?.clear()
        }

        fun allow(packageName: String, ruleId: String, times: Int, back: Boolean, now: Long): Boolean {
            val state = app(packageName)
            val last = state.lastAction
            if (last != null && now >= last && now - last < POPUP_GAP_MS) return false
            if ((state.fired[ruleId] ?: 0) >= times) return false
            if (back) {
                val lastBack = state.lastBack
                if (lastBack != null && now >= lastBack && now - lastBack < BACK_GAP_MS) return false
                if (state.backs.count { now >= it && now - it < MINUTE_MS } >= BACK_PER_MINUTE) return false
            }
            return true
        }

        fun record(packageName: String, ruleId: String, back: Boolean, now: Long) {
            val state = app(packageName)
            state.lastAction = now
            state.fired[ruleId] = (state.fired[ruleId] ?: 0) + 1
            if (back) {
                state.lastBack = now
                state.backs.removeAll { now < it || now - it >= MINUTE_MS }
                state.backs.add(now)
            }
        }

        companion object {
            private const val MAX_APPS = 64
        }
    }
}
