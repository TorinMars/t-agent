package local.tagent.android

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.format.DateUtils
import android.view.View
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.SkipAdStats
import local.tagent.android.core.SkipRules
import local.tagent.android.core.SkipRulesTransfer
import java.io.File

/**
 * App settings › Skip ads ("Skipping splash ads and pop-ups" and "Rule files" in docs/design/android-skip-ads.md). Three parts:
 * - the service: what it does, its state in Android's accessibility settings with "Open settings", the Android 13 hint;
 * - the rules, kept by the engine and shared by every linked engine (`/api/android-app/skip-rules`; this screen is the only place they are edited since their card
 *   left the page): the built-in rules, each imported set (switch; a tap offers Update for an address, Export, the LiTiaotiao summary, Delete), Import (a file, the
 *   clipboard or an https address), Export (every rule the phone uses, as one file: save, share or copy), Convert a LiTiaotiao file (its summary, then Save or
 *   Import these rules), Update now;
 * - this phone: the counts, the apps it acted in with a switch each, Reset counts; and the shared list of apps where skipping is off (Remove, Add an app).
 * After every change the phone's copy is fetched again (SkipRulesSync), so the service uses it at once.
 */
class SkipAdsActivity : SettingsScreen() {
    override val screenTitle = R.string.settings_skip_ads

    private var rulesBox: LinearLayout? = null
    private var view: SkipRulesTransfer.View? = null
    private var loadError: String? = null
    private var busy = false

    /** What a picked file is for: import it, or convert it. */
    private var pickFor = PICK_IMPORT

    /** The text waiting to be written into the file the person chose ("Save to a file"). */
    private var pendingSave: String? = null

    private val pick = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let { picked(it) } }
    private val save = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri -> uri?.let { writeTo(it) } }

    private companion object {
        const val PICK_IMPORT = 0
        const val PICK_CONVERT = 1
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        load()
    }

    override fun onStart() {
        super.onStart()
        build()
    }

    // ---- The screen ----

    private fun build() {
        list.removeAllViews()
        row(getString(R.string.settings_skip_intro), null)
        val on = accessibilityServiceOn(SkipAdService::class.java.name)
        actionRow(getString(R.string.settings_skip_state), getString(if (on) R.string.settings_skip_state_on else R.string.settings_skip_state_off), R.string.settings_skip_open) {
            openAccessibilitySettings()
        }
        if (!on && Build.VERSION.SDK_INT >= 33) {
            actionRow(getString(R.string.settings_skip_restricted), getString(R.string.settings_skip_restricted_detail), R.string.settings_skip_restricted_open) { openAppDetails() }
        }

        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        list.addView(box)
        rulesBox = box
        buildRules()

        section(R.string.settings_skip_phone)
        val stats = SkipAdStats(PrefsStore(this, SkipAdFiles.PREFS)).snapshot()
        row(getString(R.string.settings_skip_counts), getString(R.string.settings_skip_counts_value, stats.ads, stats.popups))
        if (stats.apps.isEmpty()) {
            row(getString(R.string.settings_skip_none), null)
        } else {
            val rules = SkipRulesFile(this).read()
            for (app in stats.apps) {
                val label = appLabel(app.packageName)
                val lastText = DateUtils.formatDateTime(this, app.lastMs, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH)
                // The switch is the shared list of apps where skipping is off (kept by the engine); it is on while the app is not in that list.
                val item = switchRow(label, getString(R.string.settings_skip_app_detail, app.ads, app.popups, lastText), app.packageName !in rules.offApps) { toggle ->
                    setSkipInApp(app.packageName, toggle)
                }
                item.toggle.contentDescription = getString(R.string.settings_skip_app_switch, label)
            }
            val reset = row(getString(R.string.settings_skip_reset), getString(R.string.settings_skip_reset_detail)) { confirmResetSkips() }
            reset.title.setTextColor(getColor(R.color.error))
        }
    }

    /** The rules part: built again on its own after each answer of the engine. */
    private fun buildRules() {
        val box = rulesBox ?: return
        box.removeAllViews()
        parent = box
        try {
            section(R.string.settings_skip_rules)
            note(getString(R.string.settings_skip_rules_detail))
            val current = view
            if (current == null) {
                val error = loadError
                if (error == null) {
                    row(getString(R.string.settings_skip_loading), null).progress.visibility = View.VISIBLE
                } else {
                    val failed = actionRow(getString(R.string.settings_skip_load_failed), error, R.string.offline_try_again) { load() }
                    failed.subtitle.setTextColor(getColor(R.color.error))
                }
            } else {
                val builtin = switchRow(getString(R.string.settings_skip_builtin), getString(R.string.settings_skip_builtin_detail), current.builtin) { toggle ->
                    change("POST", SkipRulesTransfer.builtinUrl(base() ?: return@switchRow), SkipRulesTransfer.enabledBody(toggle.isChecked))
                }
                builtin.toggle.isEnabled = !busy
                if (current.sets.isEmpty()) row(getString(R.string.settings_skip_no_sets), null)
                for (set in current.sets) setRow(set)
            }
            actionRow(getString(R.string.settings_skip_import), getString(R.string.settings_skip_import_detail), R.string.settings_skip_import_button) { chooseSource(PICK_IMPORT) }
            actionRow(getString(R.string.settings_skip_export), getString(R.string.settings_skip_export_detail), R.string.settings_skip_export_button) { exportAll() }
            actionRow(getString(R.string.settings_skip_convert), getString(R.string.settings_skip_convert_detail), R.string.settings_skip_convert_button) { chooseSource(PICK_CONVERT) }
            if (current != null && current.sets.any { it.fromAddress }) {
                actionRow(getString(R.string.settings_skip_update_all), getString(R.string.settings_skip_update_all_detail), R.string.vpn_update) { updateAll() }
            }
            if (busy) row(getString(R.string.settings_skip_working), null).progress.visibility = View.VISIBLE

            section(R.string.settings_skip_off_title)
            note(getString(R.string.settings_skip_off_detail))
            if (current != null) {
                if (current.offApps.isEmpty()) row(getString(R.string.settings_skip_off_none), null)
                for (name in current.offApps) {
                    val label = appLabel(name)
                    actionRow(label, if (label != name) name else null, R.string.settings_skip_off_remove) {
                        change("POST", SkipRules.offAppsUrl(base() ?: return@actionRow), SkipRules.offAppsBody(name, off = false))
                    }.action.contentDescription = getString(R.string.settings_skip_off_remove_named, label)
                }
            }
            actionRow(getString(R.string.settings_skip_off_add), null, R.string.settings_skip_off_add_button) { addOffApp() }
        } finally {
            parent = null
        }
    }

    private fun setRow(set: SkipRulesTransfer.RuleSetInfo) {
        val lines = mutableListOf(getString(R.string.settings_skip_set_counts, set.ruleCount, set.splash, set.popup))
        if (set.source.isNotEmpty()) lines.add(set.source)
        set.lastUpdateMs?.let { lines.add(getString(R.string.settings_skip_set_updated, whenText(it))) }
        val item = switchRow(set.name, lines.joinToString("\n"), set.enabled) { toggle ->
            change("POST", SkipRulesTransfer.setUrl(base() ?: return@switchRow, set.id), SkipRulesTransfer.enabledBody(toggle.isChecked))
        }
        item.toggle.isEnabled = !busy
        // The row itself offers the set's actions; the switch keeps its own tap.
        item.view.setOnClickListener { setActions(set) }
        set.lastError?.let { note(getString(R.string.settings_skip_set_failed, it), error = true) }
    }

    private fun whenText(ms: Long): String =
        DateUtils.formatDateTime(this, ms, DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_SHOW_TIME or DateUtils.FORMAT_ABBREV_MONTH)

    private fun appLabel(name: String): String = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(name, 0)).toString()
    } catch (e: PackageManager.NameNotFoundException) {
        name
    }

    private fun base(): String? = engineBase()

    // ---- The engine ----

    private fun load() {
        val address = base()
        if (address == null) {
            loadError = getString(R.string.settings_engine_no_answer)
            buildRules()
            return
        }
        loadError = null
        engineCall("GET", SkipRulesTransfer.viewUrl(address)) { answer ->
            val parsed = answer?.takeIf { it.status == 200 }?.let { SkipRulesTransfer.parseView(it.body) }
            if (parsed != null) view = parsed else loadError = failureText(answer)
            buildRules()
        }
    }

    /** One change of the rules (a switch, a removal): busy while it runs, then the view and the phone's copy are read again. A failure is said and undone. */
    private fun change(method: String, url: String, body: String?, done: ((Boolean) -> Unit)? = null) {
        if (busy) return
        busy = true
        buildRules()
        engineCall(method, url, body) { answer ->
            busy = false
            val ok = answer != null && answer.status == 200
            if (!ok) Toast.makeText(this, failureText(answer), Toast.LENGTH_LONG).show()
            done?.invoke(ok)
            afterChange()
        }
    }

    private fun afterChange() {
        load()
        base()?.let { SkipRulesSync.fetch(this, it, force = true) }
    }

    // ---- The actions of a set ----

    private fun setActions(set: SkipRulesTransfer.RuleSetInfo) {
        val actions = mutableListOf<Pair<Int, () -> Unit>>()
        if (set.fromAddress) actions.add(R.string.settings_skip_set_update to { refreshSet(set) })
        actions.add(R.string.settings_skip_set_export to { exportSet(set) })
        if (set.litiaotiao && set.summary != null) {
            actions.add(R.string.settings_skip_set_summary to { linesDialog(getString(R.string.settings_skip_converted_title), Words.skipSummary(this, SkipRulesTransfer.summaryLines(set.summary))) })
        }
        actions.add(R.string.settings_skip_set_delete to { confirmDelete(set) })
        MaterialAlertDialogBuilder(this)
            .setTitle(set.name)
            .setItems(actions.map { getString(it.first) }.toTypedArray()) { _, which -> actions[which].second() }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun refreshSet(set: SkipRulesTransfer.RuleSetInfo) {
        val address = base() ?: return
        change("POST", SkipRulesTransfer.refreshUrl(address, set.id), null) { ok -> if (ok) Toast.makeText(this, R.string.settings_skip_updated, Toast.LENGTH_SHORT).show() }
    }

    private fun confirmDelete(set: SkipRulesTransfer.RuleSetInfo) {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.settings_skip_delete_title)
            .setMessage(getString(R.string.settings_skip_delete_message, set.name))
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.settings_skip_set_delete) { _, _ -> change("DELETE", SkipRulesTransfer.setUrl(base() ?: return@setPositiveButton, set.id), null) }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
    }

    private fun exportSet(set: SkipRulesTransfer.RuleSetInfo) {
        val address = base() ?: return
        engineCall("GET", SkipRulesTransfer.exportSetUrl(address, set.id)) { answer ->
            if (answer != null && answer.status == 200) offerText(answer.body, SkipRulesTransfer.ruleCount(answer.body)) else Toast.makeText(this, failureText(answer), Toast.LENGTH_LONG).show()
        }
    }

    private fun updateAll() {
        val address = base() ?: return
        val sets = view?.sets?.filter { it.fromAddress }.orEmpty()
        if (busy || sets.isEmpty()) return
        busy = true
        buildRules()
        var left = sets.size
        var failed = 0
        for (set in sets) {
            engineCall("POST", SkipRulesTransfer.refreshUrl(address, set.id)) { answer ->
                if (answer == null || answer.status != 200) failed += 1
                left -= 1
                if (left == 0) {
                    busy = false
                    Toast.makeText(this, if (failed == 0) getString(R.string.settings_skip_updated) else getString(R.string.settings_skip_update_failed, failed), Toast.LENGTH_LONG).show()
                    afterChange()
                }
            }
        }
    }

    // ---- Import and convert ----

    /** Where the rules come from: a file, the clipboard (text copied from an export or a web page) or an https address. */
    private fun chooseSource(purpose: Int) {
        if (busy) return
        val title = if (purpose == PICK_IMPORT) R.string.settings_skip_import else R.string.settings_skip_convert
        val choices = arrayOf(getString(R.string.settings_skip_from_file), getString(R.string.settings_skip_from_clipboard), getString(R.string.settings_skip_from_address))
        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setItems(choices) { _, which ->
                when (which) {
                    0 -> {
                        pickFor = purpose
                        try {
                            pick.launch(arrayOf("application/json", "text/plain", "application/octet-stream", "*/*"))
                        } catch (e: android.content.ActivityNotFoundException) {
                            Toast.makeText(this, R.string.page_no_picker, Toast.LENGTH_SHORT).show()
                        }
                    }
                    1 -> fromClipboard(purpose)
                    else -> fromAddress(purpose)
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun fromClipboard(purpose: Int) {
        val text = clipboardText()
        if (text == null || !SkipRulesTransfer.looksLikeRuleFile(text)) {
            Toast.makeText(this, R.string.settings_skip_clipboard_empty, Toast.LENGTH_LONG).show()
            return
        }
        send(purpose, text, SkipRulesTransfer.PASTED_NAME)
    }

    private fun fromAddress(purpose: Int) {
        textDialog(
            title = if (purpose == PICK_IMPORT) R.string.settings_skip_import else R.string.settings_skip_convert,
            label = R.string.settings_skip_address, initial = "", action = if (purpose == PICK_IMPORT) R.string.settings_skip_import_button else R.string.settings_skip_convert_button,
            helper = getString(R.string.settings_skip_address_helper),
            check = { if (SkipRulesTransfer.isHttpsAddress(it)) null else getString(R.string.settings_skip_address_bad) },
        ) { value, finish ->
            val address = base()
            if (address == null) {
                finish(getString(R.string.settings_engine_no_answer))
                return@textDialog
            }
            val url = if (purpose == PICK_IMPORT) SkipRulesTransfer.importUrl(address) else SkipRulesTransfer.convertUrl(address)
            val body = if (purpose == PICK_IMPORT) SkipRulesTransfer.importAddressBody(value) else SkipRulesTransfer.convertAddressBody(value)
            engineCall("POST", url, body, readTimeoutMs = 45_000) { answer ->
                if (answer != null && answer.status == 200) {
                    finish(null)
                    if (purpose == PICK_IMPORT) imported(answer.body) else converted(answer.body, value.trim(), "")
                } else {
                    finish(SkipRulesTransfer.errorLines(answer?.body.orEmpty()).firstOrNull() ?: failureText(answer))
                    refused(answer)
                }
            }
        }
    }

    private fun picked(uri: Uri) {
        val name = displayName(uri) ?: SkipRulesTransfer.FILE_NAME
        val bytes = try {
            contentResolver.openInputStream(uri)?.use { stream -> stream.readNBytesCompat(SkipRules.MAX_FILE_BYTES + 1) }
        } catch (e: Exception) {
            null
        }
        if (bytes == null) {
            Toast.makeText(this, R.string.settings_skip_file_unreadable, Toast.LENGTH_LONG).show()
            return
        }
        if (bytes.size > SkipRules.MAX_FILE_BYTES) {
            Toast.makeText(this, R.string.settings_skip_file_too_large, Toast.LENGTH_LONG).show()
            return
        }
        send(pickFor, String(bytes, Charsets.UTF_8), name)
    }

    private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (out.size() < limit) {
            val read = read(buffer, 0, minOf(buffer.size, limit - out.size()))
            if (read < 0) break
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    private fun displayName(uri: Uri): String? = try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0)?.take(200) else null
        }
    } catch (e: Exception) {
        null
    }

    /** Sends a file's text to the engine: imported as a new set, or converted (nothing is stored until "Import these rules"). */
    private fun send(purpose: Int, text: String, fileName: String) {
        val address = base() ?: return
        busy = true
        buildRules()
        val url = if (purpose == PICK_IMPORT) SkipRulesTransfer.importUrl(address) else SkipRulesTransfer.convertUrl(address)
        engineCall("POST", url, SkipRulesTransfer.importFileBody(text, fileName)) { answer ->
            busy = false
            buildRules()
            if (answer != null && answer.status == 200) {
                if (purpose == PICK_IMPORT) imported(answer.body) else converted(answer.body, "", fileName)
            } else {
                refused(answer)
            }
        }
    }

    private fun imported(body: String) {
        val set = SkipRulesTransfer.importedSet(body)
        Toast.makeText(this, getString(R.string.settings_skip_imported, set?.name ?: ""), Toast.LENGTH_SHORT).show()
        if (set != null && set.litiaotiao && set.summary != null) {
            linesDialog(getString(R.string.settings_skip_converted_title), Words.skipSummary(this, SkipRulesTransfer.summaryLines(set.summary)))
        }
        afterChange()
    }

    /** A refused file: each error with the number of its rule, else the engine's message. */
    private fun refused(answer: HttpAnswer?) {
        val lines = SkipRulesTransfer.errorLines(answer?.body.orEmpty()).ifEmpty { listOf(failureText(answer)) }
        linesDialog(getString(R.string.settings_skip_refused_title), lines)
    }

    /** The converter's answer: its summary and three ways on (Cancel, Save, Import these rules). */
    private fun converted(body: String, url: String, fileName: String) {
        val result = SkipRulesTransfer.parseConverted(body, url, fileName)
        if (result == null) {
            Toast.makeText(this, R.string.settings_engine_no_answer, Toast.LENGTH_LONG).show()
            return
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(getString(R.string.settings_skip_converted_named, result.name))
            .setMessage(Words.skipSummary(this, SkipRulesTransfer.summaryLines(result.summary)).joinToString("\n"))
            .setNegativeButton(R.string.cancel, null)
            .setNeutralButton(R.string.settings_skip_converted_save) { _, _ -> offerText(result.rulesText, SkipRulesTransfer.ruleCount(result.rulesText)) }
            .setPositiveButton(R.string.settings_skip_converted_import) { _, _ ->
                val address = base() ?: return@setPositiveButton
                busy = true
                buildRules()
                engineCall("POST", SkipRulesTransfer.importUrl(address), SkipRulesTransfer.importConvertedBody(result)) { answer ->
                    busy = false
                    buildRules()
                    if (answer != null && answer.status == 200) imported(answer.body) else refused(answer)
                }
            }
            .show()
    }

    // ---- Export ----

    /** Every rule the phone uses, as one file of our format: from the engine when it answers, else from the phone's own copy. */
    private fun exportAll() {
        val address = base()
        val updatedAt = java.time.Instant.now().toString()
        val fromCopy = { SkipRulesFile(this).text()?.let { SkipRulesTransfer.exportText(it, updatedAt) } }
        if (address == null) {
            fromCopy()?.let { offerText(it, SkipRulesTransfer.ruleCount(it)) } ?: Toast.makeText(this, R.string.settings_engine_no_answer, Toast.LENGTH_LONG).show()
            return
        }
        engineCall("GET", SkipRules.rulesUrl(address)) { answer ->
            val text = answer?.takeIf { it.status == 200 }?.let { SkipRulesTransfer.exportText(it.body, updatedAt) } ?: fromCopy()
            if (text == null) Toast.makeText(this, failureText(answer), Toast.LENGTH_LONG).show() else offerText(text, SkipRulesTransfer.ruleCount(text))
        }
    }

    /** A rule file to take away: save it to a file the person chooses, share it with another app, or copy it (Import takes it from the clipboard). */
    private fun offerText(text: String, rules: Int) {
        val choices = arrayOf(getString(R.string.settings_skip_save_file), getString(R.string.settings_skip_share), getString(R.string.settings_skip_copy))
        MaterialAlertDialogBuilder(this)
            .setTitle(resources.getQuantityString(R.plurals.settings_skip_export_rules, rules, rules))
            .setItems(choices) { _, which ->
                when (which) {
                    0 -> {
                        pendingSave = text
                        try {
                            save.launch(SkipRulesTransfer.FILE_NAME)
                        } catch (e: android.content.ActivityNotFoundException) {
                            Toast.makeText(this, R.string.page_no_picker, Toast.LENGTH_SHORT).show()
                        }
                    }
                    1 -> share(text)
                    else -> copy("T-Agent skip rules", text)
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun writeTo(uri: Uri) {
        val text = pendingSave ?: return
        pendingSave = null
        val ok = try {
            contentResolver.openOutputStream(uri, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) } != null
        } catch (e: Exception) {
            false
        }
        Toast.makeText(this, if (ok) R.string.settings_skip_saved else R.string.settings_skip_save_failed, Toast.LENGTH_SHORT).show()
    }

    /** Shares the file through the app's FileProvider (one folder of the cache, `export/`, readable only through the address given to the other app). */
    private fun share(text: String) {
        val folder = File(cacheDir, "export").apply { mkdirs() }
        val file = File(folder, SkipRulesTransfer.FILE_NAME)
        try {
            file.writeText(text)
        } catch (e: Exception) {
            Toast.makeText(this, R.string.settings_skip_save_failed, Toast.LENGTH_SHORT).show()
            return
        }
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        val intent = Intent(Intent.ACTION_SEND).setType("application/json").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        try {
            startActivity(Intent.createChooser(intent, getString(R.string.settings_skip_share)))
        } catch (e: android.content.ActivityNotFoundException) {
            Toast.makeText(this, R.string.page_no_browser, Toast.LENGTH_SHORT).show()
        }
    }

    // ---- This phone ----

    // The per-app switch changes the shared list on the engine; the copy on the phone follows once the engine took it.
    private fun setSkipInApp(name: String, toggle: SwitchMaterial) {
        val address = base()
        val skipHere = toggle.isChecked
        if (address == null) {
            toggle.isChecked = !skipHere
            Toast.makeText(this, R.string.settings_skip_app_failed, Toast.LENGTH_LONG).show()
            return
        }
        SkipRulesSync.setOffApp(address, name, off = !skipHere) { taken ->
            if (isFinishing || isDestroyed) return@setOffApp
            if (taken) {
                afterChange()
            } else {
                toggle.isChecked = !skipHere
                Toast.makeText(this, R.string.settings_skip_app_failed, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun addOffApp() {
        textDialog(
            title = R.string.settings_skip_off_add, label = R.string.settings_skip_off_package, initial = "", action = R.string.settings_skip_off_add_button,
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS,
            check = { if (SkipRules.isPackageName(it.trim())) null else getString(R.string.settings_skip_off_package_bad) },
        ) { value, finish ->
            val address = base()
            if (address == null) {
                finish(getString(R.string.settings_engine_no_answer))
                return@textDialog
            }
            engineCall("POST", SkipRules.offAppsUrl(address), SkipRules.offAppsBody(value.trim(), off = true)) { answer ->
                if (answer != null && answer.status == 200) {
                    finish(null)
                    afterChange()
                } else {
                    finish(failureText(answer))
                }
            }
        }
    }

    private fun confirmResetSkips() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.settings_skip_reset_title)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.settings_skip_reset_confirm) { _, _ ->
                SkipAdStats(PrefsStore(this, SkipAdFiles.PREFS)).reset()
                build()
            }
            .show()
            .getButton(android.content.DialogInterface.BUTTON_POSITIVE)
            .setTextColor(getColor(R.color.error))
    }
}
