package local.tagent.android.core

import java.text.Normalizer

// The rule files of "Skipping splash ads and pop-ups" ("Rule files" in docs/design/android-skip-ads.md): the parser and the checks, a Kotlin twin of
// lib/skip-rules.js on the engine. Both read the same fixtures (test-support/skip-rules/), so they cannot drift. Plain Kotlin, no android.* import.
//
// The engine converts and checks every file at import and the phone gets the merged rules as one rule file of this format with `builtin`, `off_apps`
// and `stamp` added (`parseBundle`): a rule that fails here is dropped on its own, the others stay. A file as such is checked whole (`parse`).

/** One problem of a file: the rule's place (null for the file), the field (null for the rule) and a code of lib/skip-rules.js. */
data class RuleError(val index: Int?, val field: String?, val code: String)

enum class RuleKind { SPLASH, POPUP }

/** A trigger or a click target of a pop-up rule: a text (a part of a node's text or description) and/or a view id name; either one matches. */
data class Target(val text: String?, val viewId: String?)

/**
 * One rule. `app` is a package name or "*" (splash only), `appHash` Java's `String.hashCode()` of the package name (rules that name no package); exactly one is set.
 * Splash: `texts` and `descs` are stored normalised ([SkipRules.normalize]), `viewIds` in lower case. Pop-up: `triggers` (all must be on screen) and `click`
 * (or `back`). `builtin` is the one rule of the app's own words ([SkipRule.BUILTIN]).
 */
data class SkipRule(
    val id: String,
    val kind: RuleKind,
    val app: String?,
    val appHash: Int?,
    val activity: String?,
    val enabled: Boolean,
    val maxArea: Double?,
    val texts: List<String> = emptyList(),
    val regex: Regex? = null,
    val descs: List<String> = emptyList(),
    val viewIds: List<String> = emptyList(),
    val windowS: Int = SkipRules.DEFAULT_WINDOW_S,
    val maxTaps: Int = 1,
    val triggers: List<Target> = emptyList(),
    val click: Target? = null,
    val back: Boolean = false,
    val times: Int = 1,
    val gesture: Boolean = false,
    val builtin: Boolean = false,
) {
    /** Whether the rule is for this app: "*", its package name or the hash of it. */
    fun appliesTo(packageName: String, packageHash: Int): Boolean = app == "*" || app == packageName || (appHash != null && appHash == packageHash)

    /** Whether the rule is for this screen: no activity, or the activity's class name starts with it (a leading "." is the app's own package). */
    fun activityMatches(packageName: String, className: String?): Boolean {
        val wanted = activity ?: return true
        val actual = className ?: return false
        return actual.startsWith(if (wanted.startsWith(".")) packageName + wanted else wanted)
    }

    companion object {
        /** The app's own splash rule: its words (SkipAd.builtinWord) and the id rule, for every app, once in the first 8 seconds. */
        val BUILTIN = SkipRule(
            id = "builtin", kind = RuleKind.SPLASH, app = "*", appHash = null, activity = null, enabled = true, maxArea = null, builtin = true,
        )
    }
}

/** The result of checking a file: the rules (and its name), or every problem found (at most [SkipRules.MAX_ERRORS]). */
sealed class RuleParse {
    data class Ok(val name: String, val rules: List<SkipRule>) : RuleParse()
    data class Failed(val errors: List<RuleError>) : RuleParse()
}

/** The merged rules the phone keeps: the switch of the built-in rules, the apps where skipping is off and the custom rules. */
class RuleSet(val builtin: Boolean, val offApps: Set<String>, val rules: List<SkipRule>, val stamp: String = "") {
    /** The splash rules of this screen: the built-in one first (when it is on), then the custom ones. Nothing for an app switched off. */
    fun splashRules(packageName: String, className: String?): List<SkipRule> {
        if (packageName in offApps) return emptyList()
        val hash = packageName.hashCode()
        val list = ArrayList<SkipRule>()
        if (builtin) list.add(SkipRule.BUILTIN)
        for (rule in rules) if (rule.kind == RuleKind.SPLASH && rule.enabled && rule.appliesTo(packageName, hash) && rule.activityMatches(packageName, className)) list.add(rule)
        return list
    }

    /** The pop-up rules of this screen. Nothing for an app switched off. */
    fun popupRules(packageName: String, className: String?): List<SkipRule> {
        if (packageName in offApps) return emptyList()
        val hash = packageName.hashCode()
        return rules.filter { it.kind == RuleKind.POPUP && it.enabled && it.appliesTo(packageName, hash) && it.activityMatches(packageName, className) }
    }

    /** Whether any pop-up rule is for this app (any screen): the apps that have none are not looked at for pop-ups at all. */
    fun hasPopupRules(packageName: String): Boolean {
        if (packageName in offApps) return false
        val hash = packageName.hashCode()
        return rules.any { it.kind == RuleKind.POPUP && it.enabled && it.appliesTo(packageName, hash) }
    }

    companion object {
        val DEFAULT = RuleSet(true, emptySet(), emptyList())
    }
}

object SkipRules {
    const val FORMAT = "t-agent-skip-rules"
    const val VERSION = 1
    const val MAX_FILE_BYTES = 1024 * 1024
    const val MAX_RULES = 2000
    /** The phone keeps the enabled rules of all sets together: at most this many (the engine keeps 10 sets of 2000 rules at most, in 2 MB). */
    const val MAX_BUNDLE_RULES = 6000
    const val MAX_BUNDLE_BYTES = 4 * 1024 * 1024
    const val MAX_ERRORS = 20
    const val MAX_NAME = 80
    const val MAX_ID = 64
    const val MAX_APP = 200
    const val MAX_ACTIVITY = 200
    const val MAX_LIST = 20
    /** The longest splash text or description (also the longest node text a splash rule looks at). */
    const val MAX_TEXT = 32
    const val MAX_POPUP_TEXT = 64
    const val MAX_VIEW_ID = 100
    const val MAX_REGEX = 200
    const val MAX_TRIGGERS = 10
    const val DEFAULT_WINDOW_S = 8
    /** How often the app asks the engine for the rules while it is open (the same as the app's own updates). */
    const val FETCH_INTERVAL_MS = 30 * 60 * 1000L
    /** The longest text a regular expression looks at, and the steps it may take for it (a pattern that runs away is stopped, not waited for). */
    const val MAX_REGEX_INPUT = 64
    const val REGEX_STEP_BUDGET = 20_000

    private val ID = Regex("^[A-Za-z0-9_.-]{1,64}$")
    private val PACKAGE = Regex("^[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+$")
    private val ACTIVITY = Regex("^[A-Za-z0-9_.$]+$")
    // The countdown of a text: digits, then seconds as "s", "sec", "seconds" or the Chinese word for it, and the Chinese "after" that may follow ("5 s ... skip").
    private val COUNTDOWN = Regex("\\d+[ \\t\\r\\n]*(?:\u79d2|seconds?|secs?|s)(?![a-z])[ \\t\\r\\n]*\u540e?")
    private val NOT_LETTER = Regex("[^\\p{L}]")

    fun rulesUrl(base: String): String = base.trimEnd('/') + "/api/android-app/skip-rules"

    fun offAppsUrl(base: String): String = rulesUrl(base) + "/off-apps"

    /** The body of PATCH off-apps: switches skipping off (or on again) for one app. */
    fun offAppsBody(packageName: String, off: Boolean): String = Json.write(mapOf(if (off) "add" to listOf(packageName) else "remove" to listOf(packageName)))

    /** Whether to ask the engine now: never asked, the interval is over, or the clock went back. */
    fun shouldFetch(lastMs: Long?, nowMs: Long): Boolean = lastMs == null || nowMs < lastMs || nowMs - lastMs >= FETCH_INTERVAL_MS

    fun isPackageName(text: String): Boolean = text.length <= MAX_APP && PACKAGE.matches(text)

    /**
     * The one normalisation of the splash rules ("What counts as a skip button"): full-width forms to plain ones (NFKC), lower case, a countdown removed
     * ("3s", "5 sec", seconds in Chinese, and the word "after" that follows), then only letters kept. So "Skip 3", "3s Skip", "Skip (5)" are all "skip".
     */
    fun normalize(text: String): String {
        val folded = Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase()
        return NOT_LETTER.replace(COUNTDOWN.replace(folded, ""), "")
    }

    /** The part of regular expression syntax that both sides understand; null when `source` is inside it and compiles, else a short reason. */
    fun regexProblem(source: String): String? {
        var inClass = false
        var index = 0
        while (index < source.length) {
            val char = source[index]
            if (char == '\\') {
                val next = source.getOrNull(index + 1) ?: return "unsupported"
                if (next in "123456789kpPcC") return "unsupported"
                index += 1
            } else if (inClass) {
                if (char == '[' || (char == '&' && source.getOrNull(index + 1) == '&')) return "unsupported"
                if (char == ']') inClass = false
            } else if (char == '[') {
                inClass = true
            } else if (char == '(' && source.getOrNull(index + 1) == '?' && source.getOrNull(index + 2) != ':') {
                return "unsupported"
            }
            index += 1
        }
        if (inClass) return "unterminated"
        return try {
            Regex(source, RegexOption.IGNORE_CASE)
            null
        } catch (e: IllegalArgumentException) {
            "compile"
        }
    }

    private fun isObject(value: Any?) = value is Map<*, *>

    private fun present(map: Map<*, *>, key: String): Any? = map[key]

    // ---- A file ----

    /** Checks the text of a file the way the engine does: the size, JSON, the format and every rule. */
    fun parse(text: String): RuleParse {
        if (text.toByteArray(Charsets.UTF_8).size > MAX_FILE_BYTES) return fileError("TOO_LARGE")
        val value = try {
            Json.parse(text)
        } catch (e: JsonException) {
            return fileError("NOT_JSON")
        }
        return parseObject(value)
    }

    private fun fileError(code: String, field: String? = null) = RuleParse.Failed(listOf(RuleError(null, field, code)))

    fun parseObject(value: Any?): RuleParse {
        if (value !is Map<*, *>) return fileError("NOT_OBJECT")
        if (value["format"] != FORMAT) return fileError("BAD_FORMAT")
        if ((value["version"] as? Double) != VERSION.toDouble()) return fileError("BAD_VERSION")
        val list = value["rules"] as? List<*> ?: return fileError("RULES_MISSING")
        if (list.size > MAX_RULES) return fileError("TOO_MANY_RULES")
        var name = "Imported rules"
        if (value["name"] != null) {
            val given = value["name"] as? String
            if (given == null || given.isBlank()) return fileError("INVALID_TYPE", "name")
            if (given.trim().length > MAX_NAME) return fileError("TOO_LONG", "name")
            name = given.trim()
        }
        val errors = ArrayList<RuleError>()
        val rules = ArrayList<SkipRule>()
        val ids = HashSet<String>()
        list.forEachIndexed { index, raw ->
            val rule = checkRule(raw, index, ids, errors)
            if (rule != null) rules.add(rule)
        }
        if (errors.isNotEmpty()) return RuleParse.Failed(errors.take(MAX_ERRORS))
        return RuleParse.Ok(name, rules)
    }

    // ---- The merged rules of the engine ----

    /**
     * The rules the phone fetched: a rule file of this format with `builtin`, `off_apps` and `stamp` added. A rule that is not valid is left out, the others
     * stay (the engine checked them, so this is only a second line of defence); null when the text is not such a file at all.
     */
    fun parseBundle(text: String): RuleSet? {
        if (text.toByteArray(Charsets.UTF_8).size > MAX_BUNDLE_BYTES) return null
        val value = try {
            Json.parse(text)
        } catch (e: JsonException) {
            return null
        } as? Map<*, *> ?: return null
        if (value["format"] != FORMAT || (value["version"] as? Double) != VERSION.toDouble()) return null
        val list = value["rules"] as? List<*> ?: return null
        val rules = ArrayList<SkipRule>()
        val ids = HashSet<String>()
        for ((index, raw) in list.take(MAX_BUNDLE_RULES).withIndex()) {
            val rule = checkRule(raw, index, ids, ArrayList()) ?: continue
            if (rule.enabled) rules.add(rule)
        }
        val off = HashSet<String>()
        for (item in (value["off_apps"] as? List<*>) ?: emptyList<Any?>()) if (item is String && isPackageName(item)) off.add(item)
        return RuleSet(value["builtin"] != false, off, rules, (value["stamp"] as? String)?.take(64) ?: "")
    }

    // ---- One rule ----

    private fun checkRule(raw: Any?, index: Int, ids: MutableSet<String>, errors: MutableList<RuleError>): SkipRule? {
        val before = errors.size
        fun fail(field: String?, code: String) { errors.add(RuleError(index, field, code)) }
        if (raw !is Map<*, *>) {
            fail(null, "NOT_OBJECT")
            return null
        }

        fun text(field: String, required: Boolean, pattern: Regex, max: Int): String? {
            val value = raw[field]
            if (value == null) {
                if (required) fail(field, "MISSING")
                return null
            }
            if (value !is String) { fail(field, "INVALID_TYPE"); return null }
            if (value.length > max) { fail(field, "TOO_LONG"); return null }
            if (value.isEmpty() || !pattern.matches(value)) { fail(field, "INVALID_VALUE"); return null }
            return value
        }

        val id = text("id", true, ID, MAX_ID)
        if (id != null) {
            if (!ids.add(id)) fail("id", "DUPLICATE_ID")
        }
        var kind = RuleKind.SPLASH
        val kindValue = raw["kind"]
        if (kindValue != null) {
            when (kindValue) {
                !is String -> fail("kind", "INVALID_TYPE")
                "splash" -> kind = RuleKind.SPLASH
                "popup" -> kind = RuleKind.POPUP
                else -> fail("kind", "INVALID_VALUE")
            }
        }

        var app: String? = null
        var appHash: Int? = null
        val appValue = raw["app"]
        val hashValue = raw["app_hash"]
        if (appValue != null && hashValue != null) {
            fail("app_hash", "CONFLICT")
        } else if (hashValue != null) {
            if (hashValue !is Double || hashValue.isNaN() || hashValue.isInfinite()) fail("app_hash", "INVALID_TYPE")
            else if (hashValue != Math.floor(hashValue) || hashValue < Int.MIN_VALUE.toDouble() || hashValue > Int.MAX_VALUE.toDouble()) fail("app_hash", "OUT_OF_RANGE")
            else appHash = hashValue.toInt()
        } else if (appValue == "*") {
            if (kind == RuleKind.POPUP) fail("app", "INVALID_VALUE") else app = "*"
        } else {
            app = text("app", true, PACKAGE, MAX_APP)
        }
        val activity = text("activity", false, ACTIVITY, MAX_ACTIVITY)

        var triggers: List<Target> = emptyList()
        var click: Target? = null
        var back = false
        var times = 1
        var gesture = false
        var texts: List<String> = emptyList()
        var descs: List<String> = emptyList()
        var viewIds: List<String> = emptyList()
        var regex: Regex? = null
        var windowS = DEFAULT_WINDOW_S
        var maxTaps = 1

        fun number(field: String, integer: Boolean, min: Double, max: Double, fallback: Double): Double {
            val value = raw[field] ?: return fallback
            if (value !is Double || value.isNaN() || value.isInfinite()) { fail(field, "INVALID_TYPE"); return fallback }
            if ((integer && value != Math.floor(value)) || value < min || value > max) { fail(field, "OUT_OF_RANGE"); return fallback }
            return value
        }

        if (kind == RuleKind.POPUP) {
            val whenValue = raw["when"]
            if (whenValue == null) fail("when", "MISSING")
            else if (whenValue !is List<*>) fail("when", "INVALID_TYPE")
            else if (whenValue.isEmpty()) fail("when", "INVALID_VALUE")
            else if (whenValue.size > MAX_TRIGGERS) fail("when", "TOO_MANY")
            else {
                val list = ArrayList<Target>()
                for (item in whenValue) {
                    val target = checkTarget(item, "when", ::fail) ?: break
                    list.add(target)
                }
                if (list.size == whenValue.size) triggers = list
            }
            val clickValue = raw["click"]
            if (clickValue == null) fail("click", "MISSING")
            else if (clickValue == "back") back = true
            else if (clickValue is String) fail("click", "INVALID_VALUE")
            else click = checkTarget(clickValue, "click", ::fail)
            times = number("times", true, 1.0, 10.0, 1.0).toInt()
            val tapValue = raw["tap"]
            if (tapValue != null) {
                if (tapValue !is String) fail("tap", "INVALID_TYPE")
                else if (tapValue != "click" && tapValue != "gesture") fail("tap", "INVALID_VALUE")
                else gesture = tapValue == "gesture"
            }
        } else {
            fun list(field: String, max: Int, words: Boolean): List<String>? {
                val value = raw[field] ?: return null
                if (value !is List<*>) { fail(field, "INVALID_TYPE"); return null }
                if (value.isEmpty()) { fail(field, "INVALID_VALUE"); return null }
                if (value.size > MAX_LIST) { fail(field, "TOO_MANY"); return null }
                val items = ArrayList<String>()
                for (item in value) {
                    if (item !is String) { fail(field, "INVALID_TYPE"); return null }
                    val trimmed = item.trim()
                    if (trimmed.isEmpty()) { fail(field, "INVALID_VALUE"); return null }
                    if (trimmed.length > max) { fail(field, "TOO_LONG"); return null }
                    if (words && normalize(trimmed).isEmpty()) { fail(field, "EMPTY_TEXT"); return null }
                    items.add(trimmed)
                }
                return items
            }
            list("text", MAX_TEXT, true)?.let { texts = it.map { word -> normalize(word) } }
            list("desc", MAX_TEXT, true)?.let { descs = it.map { word -> normalize(word) } }
            list("view_id", MAX_VIEW_ID, false)?.let { viewIds = it.map { word -> word.lowercase() } }
            val regexValue = raw["text_regex"]
            if (regexValue != null) {
                if (regexValue !is String) fail("text_regex", "INVALID_TYPE")
                else if (regexValue.length > MAX_REGEX) fail("text_regex", "TOO_LONG")
                else if (regexValue.isEmpty() || regexProblem(regexValue) != null) fail("text_regex", "BAD_REGEX")
                else regex = Regex(regexValue, RegexOption.IGNORE_CASE)
            }
            if (raw["text"] == null && raw["text_regex"] == null && raw["desc"] == null && raw["view_id"] == null) fail(null, "NO_MATCHER")
            windowS = number("window_s", true, 1.0, 30.0, DEFAULT_WINDOW_S.toDouble()).toInt()
            maxTaps = number("max_taps", true, 1.0, 3.0, 1.0).toInt()
        }

        var maxArea: Double? = null
        val areaValue = raw["max_area"]
        if (areaValue != null) {
            if (areaValue !is Double || areaValue.isNaN() || areaValue.isInfinite()) fail("max_area", "INVALID_TYPE")
            else if (!(areaValue > 0.0 && areaValue <= 1.0)) fail("max_area", "OUT_OF_RANGE")
            else maxArea = areaValue
        }
        var enabled = true
        val enabledValue = raw["enabled"]
        if (enabledValue != null) {
            if (enabledValue !is Boolean) fail("enabled", "INVALID_TYPE") else enabled = enabledValue
        }
        if (errors.size != before || id == null) return null
        return SkipRule(
            id = id, kind = kind, app = app, appHash = appHash, activity = activity, enabled = enabled, maxArea = maxArea, texts = texts, regex = regex,
            descs = descs, viewIds = viewIds, windowS = windowS, maxTaps = maxTaps, triggers = triggers, click = click, back = back, times = times, gesture = gesture,
        )
    }

    // A pop-up trigger or click target: { text } and/or { view_id }.
    private fun checkTarget(value: Any?, field: String, fail: (String?, String) -> Unit): Target? {
        if (value !is Map<*, *>) { fail(field, "INVALID_TYPE"); return null }
        var text: String? = null
        var viewId: String? = null
        val textValue = value["text"]
        if (textValue != null) {
            if (textValue !is String) { fail(field, "INVALID_TYPE"); return null }
            val trimmed = textValue.trim()
            if (trimmed.isEmpty()) { fail(field, "INVALID_VALUE"); return null }
            if (trimmed.length > MAX_POPUP_TEXT) { fail(field, "TOO_LONG"); return null }
            text = trimmed
        }
        val idValue = value["view_id"]
        if (idValue != null) {
            if (idValue !is String) { fail(field, "INVALID_TYPE"); return null }
            val trimmed = idValue.trim()
            if (trimmed.isEmpty()) { fail(field, "INVALID_VALUE"); return null }
            if (trimmed.length > MAX_VIEW_ID) { fail(field, "TOO_LONG"); return null }
            viewId = trimmed
        }
        if (text == null && viewId == null) { fail(field, "INVALID_VALUE"); return null }
        return Target(text, viewId)
    }

    /** Whether `text` matches the regular expression of a rule: searched (not matched whole), at most [MAX_REGEX_INPUT] characters, stopped when it runs away. */
    fun regexMatches(regex: Regex, text: String): Boolean {
        if (text.length > MAX_REGEX_INPUT) return false
        return try {
            regex.containsMatchIn(BudgetedText(text, REGEX_STEP_BUDGET))
        } catch (e: RegexBudgetExceeded) {
            false
        }
    }
}

class RegexBudgetExceeded : RuntimeException()

/** A text that counts the characters the matcher reads and gives up after `budget` of them, so a pattern that backtracks without end cannot hold the service. */
class BudgetedText(private val text: String, private var budget: Int) : CharSequence {
    override val length: Int get() = text.length
    override fun get(index: Int): Char {
        if (--budget < 0) throw RegexBudgetExceeded()
        return text[index]
    }
    override fun subSequence(startIndex: Int, endIndex: Int): CharSequence = BudgetedText(text.substring(startIndex, endIndex), budget)
    override fun toString(): String = text
}
