package local.tagent.android.core

/**
 * The apps the VPN carries as text on the clipboard ("Paste and copy the app list" in docs/design/android-vpn.md), in the format of the owner's
 * ClashMetaForAndroid fork (its `AccessControlTransfer`), so a list moves between the two apps:
 * `{"format":"cmfa-access-control","version":1,"mode":"AcceptSelected"|"DenySelected"|"AllowAll","packages":[...]}`, or an older plain list with one
 * package per line (it keeps the current mode). A byte order mark and the spaces around the text are ignored; at most 1 MiB is read.
 *
 * Unlike the fork, which refuses a whole list with one bad name, the names are checked with T-Agent's own rules ([VpnApps.isPackageName], at most
 * [VpnApps.MAX_PACKAGES]) and what is left out is told, so the person can still take the rest. Package names only: never UIDs, which differ on every phone.
 */
object AppListTransfer {
    const val FORMAT = "cmfa-access-control"
    const val VERSION = 1
    const val MAX_TEXT = 1024 * 1024

    /** Why a text is not taken; the picker says each one in plain words. */
    enum class Problem { EMPTY, TOO_LARGE, NOT_A_LIST, UNSUPPORTED_VERSION, INVALID_MODE }

    /**
     * A list read from the clipboard. `mode` is null for a plain list (the current mode stays). `packages` are the good names, sorted, without repeats, at most
     * [VpnApps.MAX_PACKAGES]; `invalid` the entries that are not package names (in the order of the text); `overLimit` how many good names did not fit.
     */
    data class Imported(val mode: VpnApps.Mode?, val packages: List<String>, val invalid: List<String>, val overLimit: Int)

    sealed class Result {
        data class Success(val list: Imported) : Result()
        data class Failure(val problem: Problem) : Result()
    }

    private val fromFork = mapOf("AcceptSelected" to VpnApps.Mode.ALLOW, "DenySelected" to VpnApps.Mode.DENY, "AllowAll" to VpnApps.Mode.ALL)
    private val toFork = fromFork.entries.associate { (name, mode) -> mode to name }

    /** The fork's name of a mode. */
    fun forkMode(mode: VpnApps.Mode): String = toFork.getValue(mode)

    /** The choice as the fork's JSON: the packages sorted, two-space indents like the fork's own export. */
    fun encode(selection: VpnApps.Selection): String {
        val packages = selection.packages.toSortedSet()
        val list = if (packages.isEmpty()) "[]" else packages.joinToString(",\n", "[\n", "\n  ]") { "    " + Json.write(it) }
        return "{\n" +
            "  \"format\": " + Json.write(FORMAT) + ",\n" +
            "  \"version\": " + VERSION + ",\n" +
            "  \"mode\": " + Json.write(forkMode(selection.mode)) + ",\n" +
            "  \"packages\": " + list + "\n" +
            "}"
    }

    /** Reads the clipboard's text. */
    fun decode(text: String?): Result {
        if (text == null) return Result.Failure(Problem.EMPTY)
        if (text.length > MAX_TEXT) return Result.Failure(Problem.TOO_LARGE)
        val input = text.trim().removePrefix("﻿").trim()
        if (input.isEmpty()) return Result.Failure(Problem.EMPTY)
        if (input.startsWith("{")) return decodeJson(input)
        // A plain list: one package per line. Text with no package name at all is not a list (a sentence, a link).
        val names = input.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        if (names.none { VpnApps.isPackageName(it) }) return Result.Failure(Problem.NOT_A_LIST)
        return Result.Success(check(null, names))
    }

    private fun decodeJson(input: String): Result {
        val value = try { Json.parse(input) as? Map<*, *> } catch (e: JsonException) { null } ?: return Result.Failure(Problem.NOT_A_LIST)
        if (value["format"] != FORMAT) return Result.Failure(Problem.NOT_A_LIST)
        val version = value["version"] as? Double
        if (version != VERSION.toDouble()) return Result.Failure(Problem.UNSUPPORTED_VERSION)
        val mode = fromFork[value["mode"] as? String] ?: return Result.Failure(Problem.INVALID_MODE)
        val list = value["packages"] as? List<*> ?: return Result.Failure(Problem.NOT_A_LIST)
        return Result.Success(check(mode, list.map { it as? String ?: Json.write(it) }))
    }

    private fun check(mode: VpnApps.Mode?, names: List<String>): Imported {
        val good = names.filter { VpnApps.isPackageName(it) }.toSortedSet()
        val invalid = names.filter { !VpnApps.isPackageName(it) }.distinct()
        val kept = good.take(VpnApps.MAX_PACKAGES)
        return Imported(mode, kept, invalid, good.size - kept.size)
    }

    /** The choice after the paste: the list's packages, with its mode or (a plain list) the current one. */
    fun apply(current: VpnApps.Selection, list: Imported): VpnApps.Selection = VpnApps.Selection(list.mode ?: current.mode, list.packages)
}
