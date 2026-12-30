package local.tagent.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.OwnRules
import local.tagent.android.core.RouteLog
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * VPN › Recent connections ("Recent connections" in docs/design/vpn-log.md): the switch "Record routes", a search, the filters, the connections newest first
 * (two lines each), a row's details with Copy and Add rule, Copy and Clear. The list is read from the phone's own copy; while the screen is shown it takes the
 * core's newest entries every two seconds.
 */
class RoutesActivity : AppCompatActivity() {
    private companion object {
        const val SHOWN = 200
        const val REFRESH_MS = 2000L
    }

    private lateinit var store: VpnStore
    private lateinit var list: LinearLayout
    private lateinit var count: TextView
    private var entries: List<RouteLog.Entry> = emptyList()
    private var filter = RouteLog.Filter.ALL
    private var search = ""
    private val labels = HashMap<String, String>()
    private var shownKey = ""

    private val refresh = object : Runnable {
        override fun run() {
            load()
            list.postDelayed(this, REFRESH_MS)
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_routes)
        store = VpnStore(this)
        val toolbar = findViewById<MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(R.string.routes_title)
        toolbar.setNavigationOnClickListener { finish() }
        toolbar.menu.add(R.string.routes_copy).setOnMenuItemClickListener { copyAll(); true }
        toolbar.menu.add(R.string.routes_clear).setOnMenuItemClickListener { confirmClear(); true }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.routes_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        list = findViewById(R.id.routes_list)
        count = findViewById(R.id.routes_count)
        val record = findViewById<SwitchMaterial>(R.id.routes_record)
        record.isChecked = store.recordRoutes
        record.setOnCheckedChangeListener { _, on -> RouteStore.setRecording(this, on) }
        findViewById<EditText>(R.id.routes_search).addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                search = s?.toString().orEmpty()
                render()
            }
        })
        val chips = findViewById<ChipGroup>(R.id.routes_filters)
        chips.setOnCheckedStateChangeListener { _, ids ->
            filter = when (ids.firstOrNull()) {
                R.id.routes_failed -> RouteLog.Filter.FAILED
                R.id.routes_direct -> RouteLog.Filter.DIRECT
                R.id.routes_proxied -> RouteLog.Filter.PROXIED
                else -> RouteLog.Filter.ALL
            }
            render()
        }
    }

    override fun onStart() {
        super.onStart()
        list.post(refresh)
    }

    override fun onStop() {
        list.removeCallbacks(refresh)
        super.onStop()
    }

    private fun load() {
        Live.background {
            try { RouteStore.pull(this) } catch (e: Throwable) { /* the list is what was kept */ }
            val kept = RouteStore.list(this)
            Live.post {
                entries = kept
                render()
            }
        }
    }

    private fun label(app: String): String = if (app.isEmpty()) getString(R.string.routes_unknown_app) else labels.getOrPut(app) {
        try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString() } catch (e: Exception) { app }
    }

    private fun time(ms: Long): String = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date(ms))

    private fun render() {
        val rows = RouteLog.filtered(entries, filter, search, ::label)
        // Nothing is rebuilt while nothing changed, so a list being read does not move under the finger.
        val key = "${rows.size}|${rows.take(SHOWN).hashCode()}|$filter|$search"
        if (key == shownKey) return
        shownKey = key
        list.removeAllViews()
        count.text = if (rows.size > SHOWN) getString(R.string.routes_count_more, SHOWN, rows.size) else resources.getQuantityString(R.plurals.routes_count, rows.size, rows.size)
        if (rows.isEmpty()) {
            val empty = TextView(this)
            empty.setText(if (entries.isEmpty()) if (VpnRuntime.running) R.string.routes_empty else R.string.routes_empty_off else R.string.routes_none_match)
            empty.setPadding(dp(16), dp(24), dp(16), dp(24))
            empty.setTextColor(getColor(R.color.on_surface_medium))
            list.addView(empty)
            return
        }
        for (entry in rows.take(SHOWN)) list.addView(rowOf(entry))
    }

    private fun rowOf(e: RouteLog.Entry): View {
        val view = layoutInflater.inflate(R.layout.item_route, list, false)
        view.findViewById<TextView>(R.id.route_host).text = e.host
        view.findViewById<TextView>(R.id.route_time).text = time(e.last)
        val second = view.findViewById<TextView>(R.id.route_detail)
        val state = if (e.ok) RouteLog.routeText(e) else getString(R.string.routes_failed_with, RouteLog.routeText(e), e.error)
        second.text = listOfNotNull(label(e.app), state, if (e.n > 1) "×${e.n}" else null).joinToString(" · ")
        if (!e.ok) second.setTextColor(getColor(R.color.error))
        view.setOnClickListener { details(e) }
        return view
    }

    private fun details(e: RouteLog.Entry) {
        val app = if (e.app.isEmpty()) getString(R.string.routes_unknown_app) else "${label(e.app)} (${e.app})"
        val text = listOf(
            getString(R.string.routes_field_time, time(e.t) + if (e.last > e.t) " - " + time(e.last) else ""),
            getString(R.string.routes_field_app, app),
            getString(R.string.routes_field_host, "${e.host}:${e.port} ${e.net.uppercase(Locale.US)}"),
            getString(R.string.routes_field_rule, e.rule.ifEmpty { "-" }),
            getString(R.string.routes_field_route, RouteLog.routeText(e)),
            getString(R.string.routes_field_outcome, if (e.ok) getString(R.string.routes_ok) else e.error),
            getString(R.string.routes_field_count, e.n),
        ).joinToString("\n")
        MaterialAlertDialogBuilder(this)
            .setTitle(e.host)
            .setMessage(text)
            .setNegativeButton(R.string.cancel, null)
            .setNeutralButton(R.string.routes_copy) { _, _ -> copy(RouteLog.copyText(listOf(e), ::time)) }
            .setPositiveButton(R.string.rules_add) { _, _ -> RuleDialog.add(this, e.host) }
            .show()
    }

    private fun copy(text: String) {
        (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(getString(R.string.routes_title), text))
        Toast.makeText(this, R.string.routes_copied, Toast.LENGTH_SHORT).show()
    }

    private fun copyAll() = copy(RouteLog.copyText(RouteLog.filtered(entries, filter, search, ::label), ::time))

    private fun confirmClear() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.routes_clear_title)
            .setMessage(R.string.routes_clear_text)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(R.string.routes_clear) { _, _ ->
                entries = emptyList()
                render()
                RouteStore.clear(this) { told -> if (!told) Toast.makeText(this, R.string.routes_clear_engine_failed, Toast.LENGTH_LONG).show() }
            }
            .show()
    }
}
