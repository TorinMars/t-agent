package local.tagent.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.button.MaterialButton
import local.tagent.android.core.Capture

/**
 * One captured request ("HTTP/HTTPS capture" in docs/design/android-vpn.md): the request and response headers, the bodies (UTF-8 text, unpacked gzip, or base64
 * for binary), the error, and Copy as cURL and Export as JSON (to a file the person picks). The record comes from the core; nothing is written unless exported.
 */
class CaptureRecordActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_ID = "local.tagent.android.capture.ID"
    }

    private lateinit var list: LinearLayout
    private var record: Capture.Record? = null

    private val saveJson = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        val value = record ?: return@registerForActivityResult
        if (uri == null) return@registerForActivityResult
        try {
            contentResolver.openOutputStream(uri)?.use { it.write(Capture.exportJson(value).toByteArray()) }
            Toast.makeText(this, R.string.capture_exported, Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, R.string.capture_export_failed, Toast.LENGTH_LONG).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        list = findViewById(R.id.settings_list)
        val toolbar = findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(R.string.capture_record)
        toolbar.setNavigationOnClickListener { finish() }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settings_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val id = intent.getLongExtra(EXTRA_ID, -1)
        Live.background {
            val answer = CaptureClient.call(this, "get", id.toString())
            Live.post {
                record = Capture.record(answer)
                if (record == null) text(Words.captureError(this, answer) ?: getString(R.string.capture_record_gone)) else show(record!!)
            }
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private fun text(value: String, style: Int = com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2, mono: Boolean = false): TextView {
        val view = TextView(this)
        view.setTextAppearance(style)
        view.setTextColor(getColor(R.color.on_surface))
        view.setPadding(dp(16), dp(4), dp(16), dp(4))
        view.setTextIsSelectable(true)
        view.text = value
        if (mono) {
            view.typeface = android.graphics.Typeface.MONOSPACE
            view.textSize = 12f
        }
        list.addView(view)
        return view
    }

    private fun heading(title: Int) {
        val view = TextView(this)
        view.setText(title)
        view.setTextAppearance(R.style.TextAppearance_TAgent_Overline)
        view.setPadding(dp(16), dp(24), dp(16), dp(4))
        ViewCompat.setAccessibilityHeading(view, true)
        list.addView(view)
    }

    private fun body(title: Int, base64: String, headers: String, truncated: Boolean) {
        heading(title)
        val preview = Capture.preview(base64, headers, truncated)
        val kind = when (preview.kind) {
            Capture.Kind.EMPTY -> getString(R.string.capture_body_empty)
            Capture.Kind.TEXT -> getString(R.string.capture_body_text)
            Capture.Kind.GZIP_TEXT -> getString(R.string.capture_body_gzip)
            Capture.Kind.BASE64 -> getString(R.string.capture_body_base64)
        } + if (truncated) " · " + getString(R.string.capture_body_truncated) else ""
        text(kind).setTextColor(getColor(R.color.on_surface_medium))
        if (preview.text.isNotEmpty()) text(preview.text, mono = true)
    }

    private fun show(value: Capture.Record) {
        text("${value.method} ${value.url}", com.google.android.material.R.style.TextAppearance_MaterialComponents_Subtitle1)
        text(getString(R.string.capture_record_line, if (value.status > 0) value.status.toString() else "-", value.durationMs, value.uid))
        if (value.error.isNotEmpty()) text(value.error).setTextColor(getColor(R.color.error))
        val actions = LinearLayout(this)
        actions.setPadding(dp(8), dp(8), dp(8), 0)
        for ((label, action) in listOf(R.string.capture_copy_curl to { copyCurl(value) }, R.string.capture_export_json to { saveJson.launch("t-agent-request-${value.id}.json") })) {
            val button = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonOutlinedStyle)
            button.setText(label)
            button.setOnClickListener { action() }
            val params = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            params.setMargins(dp(8), 0, dp(8), 0)
            actions.addView(button, params)
        }
        list.addView(actions)
        heading(R.string.capture_request_headers)
        text(value.requestHeaders.ifEmpty { "-" }, mono = true)
        body(R.string.capture_request_body, value.requestBody, value.requestHeaders, value.requestTruncated)
        heading(R.string.capture_response_headers)
        text(value.responseHeaders.ifEmpty { "-" }, mono = true)
        body(R.string.capture_response_body, value.responseBody, value.responseHeaders, value.responseTruncated)
        list.visibility = View.VISIBLE
    }

    private fun copyCurl(value: Capture.Record) {
        Live.background {
            val answer = CaptureClient.call(this, "curl", value.id.toString())
            Live.post {
                val curl = answer?.get("curl") as? String
                if (curl == null) {
                    Toast.makeText(this, Words.captureError(this, answer) ?: getString(R.string.capture_record_gone), Toast.LENGTH_LONG).show()
                } else {
                    (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("cURL", curl))
                    Toast.makeText(this, R.string.capture_curl_copied, Toast.LENGTH_SHORT).show()
                }
            }
        }
    }
}
