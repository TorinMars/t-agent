package local.tagent.android

import android.content.Context
import local.tagent.android.core.KeyValueStore
import local.tagent.android.core.RuleSet
import local.tagent.android.core.SkipRules
import java.io.File

/**
 * The copy of the merged rules that this phone keeps ("Rule files" in docs/design/android-skip-ads.md): the answer of the engine's GET
 * /api/android-app/skip-rules, checked ([SkipRules.parseBundle]) and written to a file of the app's own folder. SkipAdService reads only this file, so
 * it works offline and right after the phone starts, and it never asks the engine for anything. No network code is here: SkipRulesSync.kt fetches.
 */
class SkipRulesFile(context: Context, private val prefs: KeyValueStore = PrefsStore(context, SkipAdFiles.PREFS)) {
    private val file = File(context.applicationContext.filesDir, "skip-rules.json")

    @Volatile private var cached: RuleSet? = null
    @Volatile private var cachedStamp: String = ""

    /** The rules of the copy: the built-in rule alone while there is none (or it is damaged). Read again only when the file changed. */
    fun read(): RuleSet {
        val stamp = if (file.isFile) "${file.lastModified()}:${file.length()}" else ""
        val hit = cached
        if (hit != null && stamp == cachedStamp) return hit
        val rules = if (stamp.isEmpty()) RuleSet.DEFAULT else runCatching { SkipRules.parseBundle(file.readText(Charsets.UTF_8)) }.getOrNull() ?: RuleSet.DEFAULT
        cached = rules
        cachedStamp = stamp
        return rules
    }

    /** The text of the copy as the engine sent it (Settings › Skip ads › Export uses it when the engine does not answer), or null. */
    fun text(): String? = try {
        if (file.isFile) file.readText(Charsets.UTF_8) else null
    } catch (e: java.io.IOException) {
        null
    }

    /** Keeps `text` as the copy when it is a valid bundle (written to a side file first, so a crash never leaves half a file). */
    fun save(text: String): Boolean {
        if (SkipRules.parseBundle(text) == null) return false
        return try {
            val side = File(file.parentFile, "skip-rules.json.part")
            side.writeText(text, Charsets.UTF_8)
            if (!side.renameTo(file)) {
                file.delete()
                if (!side.renameTo(file)) return false
            }
            cached = null
            true
        } catch (e: java.io.IOException) {
            false
        }
    }

    /** The last time the engine was asked (milliseconds since 1970), or null. */
    var lastFetchMs: Long?
        get() = prefs.getString(KEY_FETCHED)?.toLongOrNull()
        set(value) = if (value == null) prefs.remove(KEY_FETCHED) else prefs.putString(KEY_FETCHED, value.toString())

    private companion object {
        const val KEY_FETCHED = "tagent.skipads.rules.fetched"
    }
}

/** The names the skipping of ads uses for its own storage. */
object SkipAdFiles {
    /** The preferences file of the counts and of the time of the last fetch: apart from "tagent" (the engine, the lock, the notification settings). */
    const val PREFS = "tagent_skipads"
}
