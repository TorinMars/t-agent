package local.tagent.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.InputMethodManager
import local.tagent.android.core.Bounds
import local.tagent.android.core.RuleSet
import local.tagent.android.core.Screen
import local.tagent.android.core.SkipAd
import local.tagent.android.core.SkipAdStats
import local.tagent.android.core.SkipNode
import local.tagent.android.core.SkipRule

/**
 * The accessibility service of "Skipping splash ads and pop-ups" ("Skipping splash ads and pop-ups" in docs/design/android-skip-ads.md). The person turns it on in
 * Android's settings (Settings > Accessibility); it taps "Skip" on the opening ad of an app, and closes the pop-ups that a rule file names. The rules are the
 * pure code of core/SkipAd.kt and core/SkipRules.kt; this class only turns nodes into [SkipNode]s and carries out the decision.
 *
 * It is walled off from the rest of the app, on purpose: no network, no web view, no message to the engine or to the notification service, no JavaScript
 * bridge. Its only inputs are the accessibility events of the system and the copy of the rules on the phone ([SkipRulesFile]); its only outputs are one tap (a
 * click on a node, or a gesture at its place), one Back key, and the counts in a preferences file of its own ([SkipAdStats]). It stores no screen text: it
 * looks at one scan's nodes, one at a time, and keeps only a package name, a count and a time. It never acts in the T-Agent app, System UI, the launcher, the
 * input methods, Settings, the package installer or the permission controller ([SkipAd.Policy]). test/android-app.test.js checks the walls in this file.
 *
 * Events on demand ("Events on demand" in docs/design/android-skip-ads.md): at rest it asks Android only for window state changes; content changes are added
 * with `setServiceInfo` while a scan window is open or an app with pop-up rules is in front ([SkipAd.eventNeed]), and dropped again after, so the system does
 * not send every content change of every app to the process all day; the node cache follows the same window ([cache]), since a service that uses it is
 * sent the content changes anyway. It adds to the Battery counters ([PowerCounters]: numbers only).
 */
class SkipAdService : AccessibilityService() {
    private val handler = Handler(Looper.getMainLooper())
    private val windows = SkipAd.Windows()
    private val limiter = SkipAd.PopupLimiter()
    private val throttle = SkipAd.ScanThrottle()
    private lateinit var stats: SkipAdStats
    private lateinit var rulesFile: SkipRulesFile
    private var policy: SkipAd.Policy? = null
    private var policyAtMs = 0L
    private var rules: RuleSet = RuleSet.DEFAULT
    private var activityName: String? = null
    private var splashRules: List<SkipRule> = emptyList()
    private var popupRules: List<SkipRule> = emptyList()
    private var scanPending = false
    private val scanLater = Runnable {
        scanPending = false
        scan()
    }
    /** Whether content changes are asked for now; null before the first setServiceInfo. */
    private var contentAsked: Boolean? = null
    private val recheckEvents = Runnable { updateEvents(SystemClock.elapsedRealtime()) }

    override fun onServiceConnected() {
        super.onServiceConnected()
        stats = SkipAdStats(PrefsStore(this, SkipAdFiles.PREFS))
        rulesFile = SkipRulesFile(this)
        rules = rulesFile.read()
        policy = buildPolicy()
        PowerCounters.init(this)
        askForContent(false)
        SkipAdsRuntime.connected(true)
    }

    override fun onInterrupt() {
        handler.removeCallbacks(scanLater)
        scanPending = false
    }

    override fun onUnbind(intent: Intent?): Boolean {
        handler.removeCallbacks(scanLater)
        handler.removeCallbacks(recheckEvents)
        scanPending = false
        PowerCounters.skipAdsAsks = null
        SkipAdsRuntime.connected(false)
        return super.onUnbind(intent)
    }

    // ---- Events on demand ----

    /** Asks for content changes while they can matter, and drops them when they cannot ([SkipAd.eventNeed]); a timer asks again when the window ends. */
    private fun updateEvents(now: Long) {
        handler.removeCallbacks(recheckEvents)
        val current = windows.current
        val need = SkipAd.eventNeed(splashRules, popupRules, current?.let { windows.state(it, now) })
        askForContent(need.content)
        need.recheckInMs?.let { handler.postDelayed(recheckEvents, it + 50) }
    }

    /** Changes the event types of the running service (only when they change): window state changes always, content changes when [content]. */
    private fun askForContent(content: Boolean) {
        if (contentAsked == content) return
        val info = serviceInfo ?: return
        info.eventTypes = if (content) AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED else AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
        serviceInfo = info
        contentAsked = content
        cache(content)
        if (content) PowerCounters.skipContentWindow()
        PowerCounters.skipAdsAsks = if (content) "window and content changes" else "window changes"
    }

    /**
     * The node cache only while content changes are asked for ("The node cache" in docs/design/android-skip-ads.md): Android sends a service that has
     * read nodes every app's cache-critical events (content changes among them) to keep its cache right, whatever event types it asked for, until
     * `setCacheEnabled(false)` (Android 13 and later) clears that. Before Android 13 nothing can.
     */
    private fun cache(on: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        try {
            setCacheEnabled(on)
        } catch (e: Exception) {
            // The service is going.
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null || !::stats.isInitialized) return
        PowerCounters.skipEvent()
        val packageName = event.packageName?.toString() ?: return
        val now = SystemClock.elapsedRealtime()
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> {
                val current = policyNow(now)
                if (current.overlay(packageName)) return
                windows.enter(packageName, now)
                limiter.screenChanged(packageName)
                // The class name of a window state change is the activity (or a dialog's class); a framework class is not a screen of the app.
                val name = event.className?.toString()
                if (name != null && !name.startsWith("android.") && !name.startsWith("androidx.")) activityName = name
                rules = rulesFile.read()
                prepare(packageName, current)
                throttle.reset()
                schedule(now)
                updateEvents(now)
            }
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED -> {
                if (packageName != windows.current) return
                schedule(now)
            }
            else -> Unit
        }
    }

    // The rules of the app in front, for its screen: none for an app that must never be touched.
    private fun prepare(packageName: String, current: SkipAd.Policy) {
        if (current.neverAct(packageName)) {
            splashRules = emptyList()
            popupRules = emptyList()
            return
        }
        splashRules = rules.splashRules(packageName, activityName)
        popupRules = rules.popupRules(packageName, activityName)
    }

    // A scan now, or one later when the last was less than 200 ms ago (the burst of events of a screen builds up into one scan).
    private fun schedule(now: Long) {
        if (splashRules.isEmpty() && popupRules.isEmpty()) return
        val wait = throttle.delay(now)
        if (wait == 0L) {
            scan()
        } else if (!scanPending) {
            scanPending = true
            handler.postDelayed(scanLater, wait)
        }
    }

    private fun scan() {
        val packageName = windows.current ?: return
        val now = SystemClock.elapsedRealtime()
        val state = windows.state(packageName, now)
        val splash = SkipAd.eligible(splashRules, state)
        if (splash.isEmpty() && popupRules.isEmpty()) return
        PowerCounters.skipScan()
        val root = rootInActiveWindow ?: return
        try {
            if (root.packageName?.toString() != packageName) return
            val screen = screenSize()
            if (popupRules.isNotEmpty() && actOnPopup(root, packageName, screen, now)) return
            if (splash.isNotEmpty()) actOnSplash(root, packageName, splash, screen, now)
        } finally {
            recycle(root)
            // A scan at the edge of a window that just closed marked the service as a cache user again: cleared at once.
            if (contentAsked != true) cache(false)
        }
    }

    // ---- Splash ----

    private fun actOnSplash(root: AccessibilityNodeInfo, packageName: String, eligible: List<SkipRule>, screen: Screen, now: Long) {
        val found = findSplashButton(root, eligible, screen) ?: return
        val (node, rule) = found
        try {
            if (tap(node, rule, screen, gesture = false)) {
                windows.tapped(packageName)
                stats.record(packageName, popup = false, nowMs = System.currentTimeMillis())
                // The splash rules may be used up now: content changes are dropped when nothing else needs them.
                updateEvents(now)
            }
        } finally {
            recycle(node)
        }
    }

    // A breadth-first look at the window, at most 400 nodes and 24 levels deep; the first node that one of the rules accepts. A node that is not visible is
    // not opened (nothing under it is). The returned node is the caller's to recycle; every other node is recycled here.
    private fun findSplashButton(root: AccessibilityNodeInfo, eligible: List<SkipRule>, screen: Screen): Pair<AccessibilityNodeInfo, SkipRule>? {
        val budget = SkipAd.NodeBudget()
        val queue = ArrayDeque<Triple<AccessibilityNodeInfo, Int, Boolean>>()
        queue.addLast(Triple(root, 0, false))
        var result: Pair<AccessibilityNodeInfo, SkipRule>? = null
        while (queue.isNotEmpty() && result == null) {
            val (node, depth, owned) = queue.removeFirst()
            var keep = false
            if (node.isVisibleToUser) {
                if (node !== root) {
                    val described = describe(node)
                    val rule = eligible.firstOrNull { SkipAd.splashMatches(it, described, screen) }
                    if (rule != null) {
                        result = Pair(node, rule)
                        keep = true
                    }
                }
                if (result == null && depth < SkipAd.MAX_DEPTH) {
                    for (index in 0 until node.childCount) {
                        if (!budget.take()) break
                        val child = node.getChild(index) ?: continue
                        queue.addLast(Triple(child, depth + 1, true))
                    }
                }
            }
            if (owned && !keep) recycle(node)
        }
        for ((rest, _, owned) in queue) if (owned) recycle(rest)
        return result
    }

    // ---- Pop-ups ----

    // Looks for the pop-up rules of this app on the window with the platform's own searches (by text, by view id), which are cheap. At most one action.
    private fun actOnPopup(root: AccessibilityNodeInfo, packageName: String, screen: Screen, now: Long): Boolean {
        for (rule in popupRules) {
            if (!limiter.allow(packageName, rule.id, rule.times, rule.back, now)) continue
            val finder = NodeFinder(root, packageName)
            try {
                when (val decision = SkipAd.decidePopup(rule, finder, screen)) {
                    is SkipAd.PopupDecision.Back -> {
                        if (performGlobalAction(GLOBAL_ACTION_BACK)) {
                            limiter.record(packageName, rule.id, back = true, now = now)
                            stats.record(packageName, popup = true, nowMs = System.currentTimeMillis())
                            return true
                        }
                    }
                    is SkipAd.PopupDecision.Tap -> {
                        if (tap(decision.node, rule, screen, gesture = rule.gesture)) {
                            limiter.record(packageName, rule.id, back = false, now = now)
                            stats.record(packageName, popup = true, nowMs = System.currentTimeMillis())
                            return true
                        }
                    }
                    else -> Unit
                }
            } finally {
                finder.recycleAll()
            }
        }
        return false
    }

    /** The platform's searches on the window's root; every node it hands out is recycled by [recycleAll] (nodes are recycled on Android 12 and older only). */
    private class NodeFinder(private val root: AccessibilityNodeInfo, private val packageName: String) : SkipAd.Finder<AccessibilityNodeInfo> {
        private val handed = ArrayList<AccessibilityNodeInfo>()

        override fun byText(text: String): List<AccessibilityNodeInfo> = keep(root.findAccessibilityNodeInfosByText(text))

        override fun byId(name: String): List<AccessibilityNodeInfo> = keep(root.findAccessibilityNodeInfosByViewId(if (name.contains('/')) name else "$packageName:id/$name"))

        override fun describe(node: AccessibilityNodeInfo): SkipNode = describeNode(node)

        private fun keep(list: List<AccessibilityNodeInfo>?): List<AccessibilityNodeInfo> {
            val nodes = list ?: return emptyList()
            handed.addAll(nodes)
            return nodes
        }

        fun recycleAll() {
            for (node in handed) recycleNode(node)
            handed.clear()
        }
    }

    // ---- The tap ----

    // A click on the node or on the nearest clickable ancestor (up to 3 levels, and not one that is as big as the ad), else a gesture at the node's place.
    private fun tap(node: AccessibilityNodeInfo, rule: SkipRule, screen: Screen, gesture: Boolean): Boolean {
        val bounds = boundsOf(node)
        if (!gesture) {
            val ancestors = ArrayList<AccessibilityNodeInfo>()
            val usable = ArrayList<Boolean>()
            usable.add(node.isClickable)
            var current: AccessibilityNodeInfo = node
            for (level in 1..SkipAd.MAX_CLIMB) {
                val parent = current.parent ?: break
                ancestors.add(parent)
                usable.add(parent.isClickable && SkipAd.sizeOk(rule, boundsOf(parent), screen))
                current = parent
            }
            val level = SkipAd.clickTarget(usable)
            var clicked = false
            if (level != null) clicked = (if (level == 0) node else ancestors[level - 1]).performAction(AccessibilityNodeInfo.ACTION_CLICK)
            for (parent in ancestors) recycle(parent)
            if (clicked) return true
        }
        return tapAt(bounds.centerX, bounds.centerY)
    }

    private fun tapAt(x: Int, y: Int): Boolean {
        val path = Path().apply { moveTo(x.toFloat(), y.toFloat()) }
        val stroke = GestureDescription.StrokeDescription(path, 0, 50)
        return dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    // ---- Small helpers ----

    private fun screenSize(): Screen {
        val metrics = resources.displayMetrics
        return Screen(metrics.widthPixels, metrics.heightPixels)
    }

    private fun policyNow(now: Long): SkipAd.Policy {
        val current = policy
        if (current != null && now - policyAtMs < POLICY_REFRESH_MS) return current
        return buildPolicy().also { policy = it }
    }

    // The home screens (every app that answers the home intent) and the enabled input methods are looked up, not named: they are different on every phone.
    @Suppress("DEPRECATION")
    private fun buildPolicy(): SkipAd.Policy {
        policyAtMs = SystemClock.elapsedRealtime()
        val home = HashSet<String>()
        try {
            val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            for (info in packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)) info.activityInfo?.packageName?.let { home.add(it) }
            for (info in packageManager.queryIntentActivities(intent, 0)) info.activityInfo?.packageName?.let { home.add(it) }
        } catch (e: RuntimeException) {
            // keep what was found; the fixed list still holds
        }
        val methods = HashSet<String>()
        try {
            val manager = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
            manager?.enabledInputMethodList?.forEach { methods.add(it.packageName) }
        } catch (e: RuntimeException) {
            // same
        }
        return SkipAd.Policy(packageName, home, methods)
    }

    private companion object {
        const val POLICY_REFRESH_MS = 5 * 60 * 1000L

        fun boundsOf(node: AccessibilityNodeInfo): Bounds {
            val rect = Rect()
            node.getBoundsInScreen(rect)
            return Bounds(rect.left, rect.top, rect.right, rect.bottom)
        }

        // What the rules look at of one node: a short text, a short description, the id, and the flags. A long text is cut: it cannot match anything.
        fun describeNode(node: AccessibilityNodeInfo): SkipNode = SkipNode(
            text = node.text?.let { if (it.length > TEXT_CAP) it.subSequence(0, TEXT_CAP).toString() else it.toString() },
            desc = node.contentDescription?.let { if (it.length > TEXT_CAP) it.subSequence(0, TEXT_CAP).toString() else it.toString() },
            id = node.viewIdResourceName,
            clickable = node.isClickable,
            editable = node.isEditable,
            bounds = boundsOf(node),
            visible = node.isVisibleToUser,
        )

        const val TEXT_CAP = 200

        @Suppress("DEPRECATION")
        fun recycleNode(node: AccessibilityNodeInfo) {
            if (Build.VERSION.SDK_INT < 33) node.recycle()
        }
    }

    private fun describe(node: AccessibilityNodeInfo): SkipNode = describeNode(node)

    private fun recycle(node: AccessibilityNodeInfo) = recycleNode(node)
}
