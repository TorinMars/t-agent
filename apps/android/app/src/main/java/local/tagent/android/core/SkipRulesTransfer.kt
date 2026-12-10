package local.tagent.android.core

/**
 * The rules of skipping ads as the app edits them (Settings › Skip ads; "Rule files" and "The settings tree" in docs/design/android-app-settings.md): the sets the engine
 * keeps (`/api/android-app/skip-rules`, routes/android-skip-rules.js), import and export, the converter of LiTiaotiao files and the list of apps where skipping is
 * off. Pure: the addresses, the bodies, the engine's answers read into small classes, the lines of a refusal and of a conversion summary, and the text of an
 * export.
 */
object SkipRulesTransfer {
    /** The name of an exported or converted rule file. */
    const val FILE_NAME = "t-agent-skip-rules.json"

    /** The name an import from the clipboard is kept under (the set's source). */
    const val PASTED_NAME = "pasted.json"

    fun importUrl(base: String): String = SkipRules.rulesUrl(base) + "/import"
    fun convertUrl(base: String): String = SkipRules.rulesUrl(base) + "/convert"
    fun builtinUrl(base: String): String = SkipRules.rulesUrl(base) + "/builtin"
    fun viewUrl(base: String): String = SkipRules.rulesUrl(base) + "?summary=1"
    fun setUrl(base: String, id: String): String = SkipRules.rulesUrl(base) + "/sets/" + encode(id)
    fun refreshUrl(base: String, id: String): String = setUrl(base, id) + "/refresh"
    fun exportSetUrl(base: String, id: String): String = setUrl(base, id) + "/export"

    // A set id is letters, digits, '.', '_' and '-' (the engine makes them); anything else is escaped all the same.
    private fun encode(id: String): String = buildString {
        for (byte in id.toByteArray(Charsets.UTF_8)) {
            val ch = byte.toInt().toChar()
            if (ch.isLetterOrDigit() && byte >= 0 || ch == '.' || ch == '_' || ch == '-') append(ch) else append('%').append(String.format("%02X", byte.toInt() and 0xff))
        }
    }

    // ---- Bodies ----

    fun importFileBody(content: String, fileName: String): String = Json.write(mapOf("content" to content, "file_name" to fileName))
    fun importAddressBody(url: String): String = Json.write(mapOf("url" to url.trim()))
    fun convertFileBody(content: String, fileName: String): String = importFileBody(content, fileName)
    fun convertAddressBody(url: String): String = importAddressBody(url)

    /** Imports what the converter answered, without fetching again (an address is kept for the daily refresh). */
    fun importConvertedBody(converted: Converted): String = Json.write(
        mapOf(
            "content" to converted.rulesText, "file_name" to converted.fileName,
            "converted" to mapOf("url" to converted.url, "summary" to converted.summary),
        ),
    )

    fun enabledBody(enabled: Boolean): String = Json.write(mapOf("enabled" to enabled))

    /** Whether a text may be a rule file (a JSON object, or the array of a LiTiaotiao file) of at most 1 MB: the engine decides the rest. */
    fun looksLikeRuleFile(text: String): Boolean {
        val trimmed = text.trim()
        return trimmed.isNotEmpty() && (trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.toByteArray(Charsets.UTF_8).size <= SkipRules.MAX_FILE_BYTES
    }

    /** Whether an address may be a rule file's address: https only (the engine checks every address and redirect again). */
    fun isHttpsAddress(text: String): Boolean {
        val trimmed = text.trim()
        return trimmed.length in 9..2048 && trimmed.startsWith("https://", ignoreCase = true) && trimmed.none { it.code <= 0x20 }
    }

    // ---- The engine's view ----

    data class RuleSetInfo(
        val id: String,
        val name: String,
        /** The file name, or the address of a set that came from one. */
        val source: String,
        val fromAddress: Boolean,
        val litiaotiao: Boolean,
        val enabled: Boolean,
        val ruleCount: Int,
        val splash: Int,
        val popup: Int,
        val lastUpdateMs: Long?,
        val lastError: String?,
        val summary: Map<*, *>?,
    )

    data class View(val builtin: Boolean, val sets: List<RuleSetInfo>, val offApps: List<String>)

    private fun number(value: Any?): Long? = (value as? Double)?.takeIf { !it.isNaN() && it >= 0 }?.toLong()
    private fun parseMap(text: String): Map<*, *>? = try {
        Json.parse(text) as? Map<*, *>
    } catch (e: JsonException) {
        null
    }

    /** GET /api/android-app/skip-rules?summary=1, or null when it is not that answer. */
    fun parseView(text: String): View? {
        val map = parseMap(text) ?: return null
        val sets = map["sets"] as? List<*> ?: return null
        val builtin = (map["builtin"] as? Map<*, *>)?.get("enabled") != false
        val list = sets.mapNotNull { raw ->
            val set = raw as? Map<*, *> ?: return@mapNotNull null
            val id = set["id"] as? String ?: return@mapNotNull null
            val source = set["source"] as? Map<*, *>
            val fromAddress = source?.get("type") == "url"
            val kinds = set["kinds"] as? Map<*, *>
            RuleSetInfo(
                id = id,
                name = (set["name"] as? String)?.take(SkipRules.MAX_NAME) ?: id,
                source = ((if (fromAddress) source?.get("url") else source?.get("file_name")) as? String).orEmpty().take(300),
                fromAddress = fromAddress,
                litiaotiao = source?.get("format") == "litiaotiao",
                enabled = set["enabled"] != false,
                ruleCount = number(set["rule_count"])?.toInt() ?: 0,
                splash = number(kinds?.get("splash"))?.toInt() ?: 0,
                popup = number(kinds?.get("popup"))?.toInt() ?: 0,
                lastUpdateMs = number(set["last_update"]),
                lastError = (set["last_error"] as? String)?.take(300),
                summary = set["summary"] as? Map<*, *>,
            )
        }
        val off = (map["off_apps"] as? List<*>).orEmpty().filterIsInstance<String>().filter { SkipRules.isPackageName(it) }
        return View(builtin, list, off)
    }

    /** The set of an import's answer (`{ set }`), or null. */
    fun importedSet(text: String): RuleSetInfo? {
        val map = parseMap(text) ?: return null
        val set = map["set"] ?: return null
        return parseView(Json.write(mapOf("sets" to listOf(set))))?.sets?.firstOrNull()
    }

    /** The answer of the converter: our rule file (as text, to import or save), its name and the summary of the conversion. */
    data class Converted(val rulesText: String, val name: String, val summary: Map<*, *>?, val url: String, val fileName: String)

    fun parseConverted(text: String, url: String, fileName: String): Converted? {
        val map = parseMap(text) ?: return null
        val rules = map["rules"] as? Map<*, *> ?: return null
        val name = (rules["name"] as? String)?.take(SkipRules.MAX_NAME) ?: fileName.ifEmpty { url }
        return Converted(Json.writePretty(rules), name, map["summary"] as? Map<*, *>, url, fileName)
    }

    // ---- Export ----

    /**
     * The text of "Export": one rule file of our format with every rule the phone uses (the enabled rules of the enabled sets, as GET /api/android-app/skip-rules
     * or the phone's copy has them), so it can be imported again on another engine or kept. The extra fields of the phone's bundle (the built-in switch, the
     * apps where skipping is off, the stamp, the sets) are left out. Null when the text is not such a bundle.
     */
    fun exportText(bundle: String, updatedAt: String): String? {
        val map = parseMap(bundle) ?: return null
        if (map["format"] != SkipRules.FORMAT) return null
        val rules = map["rules"] as? List<*> ?: return null
        val file = LinkedHashMap<String, Any?>()
        file["format"] = SkipRules.FORMAT
        file["version"] = SkipRules.VERSION
        file["name"] = "T-Agent rules"
        file["updated_at"] = updatedAt
        file["rules"] = rules
        return Json.writePretty(file)
    }

    /** How many rules an exported text holds (for the line of the Export dialog). */
    fun ruleCount(text: String): Int = ((parseMap(text)?.get("rules")) as? List<*>)?.size ?: 0

    // ---- Refusals and summaries ----

    /**
     * The lines of a refusal: one per error of a refused file ("Rule 3, window_s: This value is out of range", at most [SkipRules.MAX_ERRORS]), else the engine's
     * message. Empty when the answer says nothing.
     */
    fun errorLines(text: String): List<String> {
        val map = parseMap(text) ?: return emptyList()
        val errors = (map["errors"] as? List<*>).orEmpty().mapNotNull { (it as? Map<*, *>)?.get("message") as? String }.map { it.take(300) }.take(SkipRules.MAX_ERRORS)
        if (errors.isNotEmpty()) return errors
        return listOfNotNull((map["message"] as? String)?.take(300)?.takeIf { it.isNotBlank() })
    }

    /** Why a rule of a LiTiaotiao file was not converted (the codes of lib/skip-rules-litiaotiao.js); [INVALID] for a code the app does not know. */
    enum class SkipReason { BAD_RULE, EMPTY_TRIGGER, TOO_MANY_TRIGGERS, EMPTY_ACTION, TEXT_TOO_LONG, BROKEN_VALUE, BAD_HASH, INVALID }

    fun reason(code: Any?): SkipReason = SkipReason.entries.firstOrNull { it != SkipReason.INVALID && it.name == code } ?: SkipReason.INVALID

    /** A line of the summary of a conversion; the Android side has the words ("Apps: 2", "  app #777, rule 5: not valid", ...). */
    enum class LineKind { APPS, CONVERTED, SKIPPED, RULE_SKIPPED, MORE, APP_SKIPPED, REPAIRED, IGNORED_FLAGS, IGNORED_KEYS }

    /** [count]: the number of the line; [app] and [rule] (1-based): which rule; [reason]: why it was skipped; [flags]: "name (count)" of each ignored setting. */
    data class SummaryLine(
        val kind: LineKind,
        val count: Long = 0,
        val app: String = "",
        val rule: Long = 0,
        val reason: SkipReason? = null,
        val flags: List<String> = emptyList(),
    )

    private fun count(value: Any?): Long = (value as? Double)?.toLong() ?: 0

    /** The lines of the summary of a LiTiaotiao conversion: what was converted, skipped (with the app, the number and the reason), repaired and ignored. */
    fun summaryLines(summary: Map<*, *>?): List<SummaryLine> {
        if (summary == null) return emptyList()
        val lines = mutableListOf(SummaryLine(LineKind.APPS, count(summary["apps"])), SummaryLine(LineKind.CONVERTED, count(summary["rules_converted"])))
        val skipped = count(summary["skipped_total"])
        if (skipped > 0) lines.add(SummaryLine(LineKind.SKIPPED, skipped))
        val rulesSkipped = (summary["rules_skipped"] as? List<*>).orEmpty().filterIsInstance<Map<*, *>>()
        for (item in rulesSkipped.take(50)) {
            lines.add(SummaryLine(LineKind.RULE_SKIPPED, app = hashText(item["app_hash"]), rule = count(item["index"]) + 1, reason = reason(item["reason"])))
        }
        if (skipped > rulesSkipped.size) lines.add(SummaryLine(LineKind.MORE))
        for (item in (summary["apps_skipped"] as? List<*>).orEmpty().filterIsInstance<Map<*, *>>().take(50)) {
            lines.add(SummaryLine(LineKind.APP_SKIPPED, app = hashText(item["app_hash"]), reason = reason(item["reason"])))
        }
        val repaired = count(summary["repaired"])
        if (repaired > 0) lines.add(SummaryLine(LineKind.REPAIRED, repaired))
        val flags = (summary["ignored_flags"] as? Map<*, *>).orEmpty().entries.map { "${it.key} (${count(it.value)})" }
        if (flags.isNotEmpty()) lines.add(SummaryLine(LineKind.IGNORED_FLAGS, flags = flags))
        val keys = count(summary["ignored_rule_keys"])
        if (keys > 0) lines.add(SummaryLine(LineKind.IGNORED_KEYS, keys))
        return lines
    }

    private fun hashText(value: Any?): String = when (value) {
        is Double -> value.toLong().toString()
        is String -> value.take(20)
        else -> "?"
    }
}
