package local.tagent.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.text.format.DateFormat
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import local.tagent.android.core.Capture
import local.tagent.android.core.Json

/**
 * The Capture screen ("HTTP/HTTPS capture" in docs/design/android-vpn.md), opened from the VPN screen: a form (capture on, decrypt HTTPS, TLS 1.2 compatibility,
 * the apps, domains and paths, saved with Save and apply; the core checks it and an error keeps the old settings), the CA certificate to export and install, and
 * the records (list, detail, cURL, JSON, the shell script of all of them, Clear, diagnostics). Everything stays on this phone.
 */
class CaptureActivity : AppCompatActivity() {
    private companion object {
        const val CLIPBOARD_LIMIT = 256 * 1024
    }

    private lateinit var list: LinearLayout
    private lateinit var store: CaptureStore
    private var form: Capture.Settings = Capture.Settings()
    private var recordsBox: LinearLayout? = null
    private var statusText: TextView? = null
    private var lastError: String? = null
    private var records: List<Capture.Record> = emptyList()
    private var pendingCert: String? = null
    private var pendingScript: Triple<String, Int, Int>? = null

    private val ticker = object : Runnable {
        override fun run() {
            loadRecords()
            list.postDelayed(this, 2000)
        }
    }
    private val changed: () -> Unit = { build() }

    private val saveCert = registerForActivityResult(ActivityResultContracts.CreateDocument("application/x-x509-ca-cert")) { uri ->
        val pem = pendingCert
        pendingCert = null
        if (uri == null || pem == null) return@registerForActivityResult
        try {
            contentResolver.openOutputStream(uri)?.use { it.write(pem.toByteArray()) }
            showSteps()
        } catch (e: Exception) {
            toast(getString(R.string.capture_export_failed))
        }
    }

    /** A script too large for the clipboard (Android refuses a clip of about 1 MB) is saved to a file instead. */
    private val saveScript = registerForActivityResult(ActivityResultContracts.CreateDocument("text/x-shellscript")) { uri ->
        val script = pendingScript
        pendingScript = null
        if (uri == null || script == null) return@registerForActivityResult
        try {
            contentResolver.openOutputStream(uri)?.use { it.write(script.first.toByteArray()) }
            toast(getString(R.string.capture_script_saved, script.second, script.third))
        } catch (e: Exception) {
            toast(getString(R.string.capture_export_failed))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        store = CaptureStore(this)
        form = store.settings.copy(enabled = VpnRuntime.captureOn)
        lastError = VpnRuntime.captureProblem
        list = findViewById(R.id.settings_list)
        val toolbar = findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(R.string.capture_title)
        toolbar.setNavigationOnClickListener { finish() }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settings_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        build()
    }

    override fun onStart() {
        super.onStart()
        VpnRuntime.listen(changed)
        form = form.copy(packages = store.settings.packages, enabled = VpnRuntime.captureOn)
        build()
        list.post(ticker)
    }

    override fun onStop() {
        VpnRuntime.unlisten(changed)
        list.removeCallbacks(ticker)
        super.onStop()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun section(title: Int, into: LinearLayout = list) {
        val text = TextView(this)
        text.setText(title)
        text.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        text.setPadding(dp(16), dp(24), dp(16), dp(4))
        ViewCompat.setAccessibilityHeading(text, true)
        into.addView(text)
    }

    private fun row(title: String, subtitle: String?, into: LinearLayout = list, onClick: (() -> Unit)? = null): Pair<View, TextView> {
        val view = LayoutInflater.from(this).inflate(R.layout.item_row, into, false)
        view.findViewById<TextView>(R.id.row_title).text = title
        val sub = view.findViewById<TextView>(R.id.row_subtitle)
        if (subtitle.isNullOrEmpty()) sub.visibility = View.GONE else sub.text = subtitle
        if (onClick != null) view.setOnClickListener { onClick() } else view.isClickable = false
        into.addView(view)
        return view to sub
    }

    private fun check(text: Int, checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
        val box = CheckBox(this)
        box.setText(text)
        box.isChecked = checked
        box.isEnabled = enabled
        box.minHeight = dp(48)
        box.setPadding(dp(8), 0, dp(16), 0)
        box.setOnCheckedChangeListener { _, value -> onChange(value) }
        val holder = LinearLayout(this)
        holder.setPadding(dp(8), 0, dp(16), 0)
        holder.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        list.addView(holder)
    }

    private fun field(hint: Int, helper: Int, lines: List<String>, enabled: Boolean, onChange: (List<String>) -> Unit) {
        val layout = TextInputLayout(this, null, com.google.android.material.R.attr.textInputStyle)
        layout.setHint(hint)
        layout.helperText = getString(helper)
        val edit = TextInputEditText(layout.context)
        edit.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        edit.minLines = 2
        edit.maxLines = 8
        edit.isEnabled = enabled
        edit.setText(lines.joinToString("\n"))
        edit.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: android.text.Editable?) { onChange(Capture.lines(s?.toString() ?: "")) }
        })
        layout.addView(edit)
        val params = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        params.setMargins(dp(16), dp(8), dp(16), dp(8))
        list.addView(layout, params)
    }

    private fun button(text: Int, contained: Boolean, enabled: Boolean, onClick: () -> Unit) {
        val button = MaterialButton(this, null, if (contained) com.google.android.material.R.attr.materialButtonStyle else com.google.android.material.R.attr.materialButtonOutlinedStyle)
        button.setText(text)
        button.isEnabled = enabled
        button.setOnClickListener { onClick() }
        val params = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        params.setMargins(dp(16), dp(8), dp(16), dp(8))
        list.addView(button, params)
    }

    // ---- The screen ----

    private fun build() {
        list.removeAllViews()
        val on = VpnRuntime.status == VpnRuntime.Status.ON
        val capable = MihomoVpnService.core(this).isFile && MihomoVpnService.captureSupported()
        section(R.string.capture_section)
        val status = row(getString(R.string.capture_status), statusLine(on, capable)).second
        statusText = status
        if (!lastError.isNullOrEmpty()) status.setTextColor(getColor(R.color.error))
        val editable = on && capable
        check(R.string.capture_enable, form.enabled, editable) { form = form.copy(enabled = it) }
        check(R.string.capture_https, form.https, editable) { form = form.copy(https = it) }
        check(R.string.capture_tls12, form.tls12Only, editable) { form = form.copy(tls12Only = it) }
        row(getString(R.string.capture_apps), appsSummary()) {
            startActivity(Intent(this, AppsActivity::class.java).putExtra(AppsActivity.EXTRA_CAPTURE, true))
        }
        field(R.string.capture_domains, R.string.capture_domains_help, form.domains, editable) { form = form.copy(domains = it) }
        field(R.string.capture_paths, R.string.capture_paths_help, form.paths, editable) { form = form.copy(paths = it) }
        button(R.string.capture_save, contained = true, enabled = editable) { save() }

        section(R.string.capture_ca_section)
        row(getString(R.string.capture_ca_export), getString(R.string.capture_ca_detail)) { exportCert() }

        section(R.string.capture_records_section)
        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        list.addView(box)
        recordsBox = box
        showRecords()
        row(getString(R.string.capture_copy_script), getString(R.string.capture_copy_script_detail)) { copyScript() }
        row(getString(R.string.capture_copy_diagnostics), getString(R.string.capture_copy_diagnostics_detail)) { copyDiagnostics() }
        row(getString(R.string.capture_clear), null) { clear() }
        row(getString(R.string.capture_local_note), null)
    }

    private fun statusLine(on: Boolean, capable: Boolean): String = when {
        !capable -> getString(R.string.capture_not_available)
        !on -> getString(R.string.capture_vpn_off)
        !lastError.isNullOrEmpty() -> lastError!!
        VpnRuntime.captureOn -> getString(R.string.capture_on, records.size)
        else -> getString(R.string.capture_off)
    }

    private fun appsSummary(): String = if (form.packages.isEmpty()) getString(R.string.capture_apps_all) else getString(R.string.vpn_apps_count, form.packages.size)

    // ---- Save ----

    private fun uidOf(name: String): Int? = try { packageManager.getApplicationInfo(name, 0).uid } catch (e: Exception) { null }

    private fun save() {
        val wanted = form.copy(packages = store.settings.packages)
        val wasOn = VpnRuntime.captureOn
        Live.background {
            val answer = CaptureClient.call(this, "configure", Capture.configurePayload(wanted) { uidOf(it) })
            val error = Words.captureError(this, answer)
            Live.post {
                if (error != null) {
                    // The core keeps its old settings; so does this phone.
                    lastError = error
                    toast(error)
                } else {
                    lastError = null
                    store.settings = wanted
                    VpnRuntime.captureOn = wanted.enabled
                    toast(getString(R.string.capture_saved))
                    // Turning capture on or off changes which apps are in the tunnel: it is set up again (the core gets the settings back after its start).
                    if (wasOn != wanted.enabled) MihomoVpnService.restart(this)
                }
                build()
            }
        }
    }

    // ---- CA ----

    private fun exportCert() {
        Live.background {
            val answer = CaptureClient.call(this, "ca")
            Live.post {
                val pem = answer?.get("pem") as? String
                if (pem == null) {
                    toast(Words.captureError(this, answer) ?: getString(R.string.capture_vpn_off))
                    return@post
                }
                pendingCert = pem
                saveCert.launch("t-agent-capture-ca.crt")
            }
        }
    }

    private fun showSteps() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.capture_ca_installed_title)
            .setMessage(R.string.capture_ca_steps)
            .setPositiveButton(R.string.vpn_close, null)
            .show()
    }

    // ---- Records ----

    private fun loadRecords() {
        if (VpnRuntime.status != VpnRuntime.Status.ON || !MihomoVpnService.core(this).isFile) return
        Live.background {
            val answer = CaptureClient.call(this, "list", timeoutMs = 5000)
            Live.post {
                if (answer == null || isFinishing) return@post
                records = Capture.records(answer)
                (answer["lastError"] as? String)?.takeIf { it.isNotEmpty() }?.let { lastError = it }
                statusText?.text = statusLine(true, true)
                showRecords()
            }
        }
    }

    private fun showRecords() {
        val box = recordsBox ?: return
        box.removeAllViews()
        if (records.isEmpty()) {
            row(getString(R.string.capture_no_records), null, box)
            return
        }
        for (record in records) {
            val time = DateFormat.getTimeFormat(this).format(java.util.Date(record.time))
            val status = if (record.error.isNotEmpty()) getString(R.string.capture_failed) else record.status.toString()
            row("${record.method} ${record.url}", "$status · $time · ${record.durationMs} ms · ${appLabel(record.uid)}", box) {
                startActivity(Intent(this, CaptureRecordActivity::class.java).putExtra(CaptureRecordActivity.EXTRA_ID, record.id))
            }
        }
    }

    private fun appLabel(uid: Int): String {
        if (uid < 0) return getString(R.string.capture_uid_unknown)
        val names = packageManager.getPackagesForUid(uid) ?: return "UID $uid"
        return names.firstOrNull()?.let { name -> try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(name, 0)).toString() } catch (e: Exception) { name } } ?: "UID $uid"
    }

    private fun copy(label: String, text: String) {
        (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(label, text))
    }

    /** All records as one shell script, fetched in parts (an answer is kept small). */
    private fun copyScript() {
        Live.background {
            val start = CaptureClient.call(this, "curl-script-start")
            val error = Words.captureError(this, start)
            if (error != null || start == null) {
                Live.post { toast(error ?: getString(R.string.capture_vpn_off)) }
                return@background
            }
            val token = (start["token"] as? Double)?.toLong() ?: 0
            val length = (start["length"] as? Double)?.toInt() ?: 0
            val text = StringBuilder()
            var offset = 0
            var failed: String? = null
            while (offset < length) {
                val part = CaptureClient.call(this, "curl-script-part", Json.write(mapOf("token" to token, "offset" to offset)))
                failed = Words.captureError(this, part)
                if (failed != null || part == null) break
                text.append(part["text"] as? String ?: "")
                val next = (part["next"] as? Double)?.toInt() ?: break
                if (next <= offset) break
                offset = next
            }
            CaptureClient.call(this, "curl-script-end", Json.write(mapOf("token" to token, "offset" to 0)))
            val copied = (start["copied"] as? Double)?.toInt() ?: 0
            val skipped = (start["skipped"] as? Double)?.toInt() ?: 0
            Live.post {
                if (failed != null) {
                    toast(failed)
                } else if (text.length > CLIPBOARD_LIMIT) {
                    pendingScript = Triple(text.toString(), copied, skipped)
                    saveScript.launch("requests.sh")
                } else {
                    copy("requests.sh", text.toString())
                    toast(getString(R.string.capture_script_copied, copied, skipped))
                }
            }
        }
    }

    private fun copyDiagnostics() {
        Live.background {
            val answer = CaptureClient.call(this, "diagnostics")
            Live.post {
                val log = answer?.get("log") as? String
                if (log == null) {
                    toast(Words.captureError(this, answer) ?: getString(R.string.capture_vpn_off))
                } else {
                    val head = "T-Agent ${BuildConfig.VERSION_NAME}, Android ${android.os.Build.VERSION.RELEASE} (${android.os.Build.VERSION.SDK_INT}), ${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}\n"
                    copy("T-Agent capture diagnostics", head + log)
                    toast(getString(R.string.capture_diagnostics_copied))
                }
            }
        }
    }

    private fun clear() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.capture_clear_title)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.capture_clear) { _, _ ->
                Live.background {
                    CaptureClient.call(this, "clear")
                    Live.post { records = emptyList(); lastError = null; build() }
                }
            }
            .show()
    }
}
