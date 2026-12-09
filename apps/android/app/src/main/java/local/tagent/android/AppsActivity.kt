package local.tagent.android

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.ListView
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.switchmaterial.SwitchMaterial
import local.tagent.android.core.SelfRoute
import local.tagent.android.core.VpnApps
import java.util.Locale

/**
 * The apps the VPN carries ("The apps the VPN carries" in docs/design/android-vpn.md): the mode (all apps, only the selected apps, all apps except the selected ones)
 * and, for the last two, the list of the apps on this phone with an icon, a label, the package name, a search field and a switch for system apps. A change is
 * kept on the phone at once, sent to the engine (so every device has it), and, while the VPN is on, the tunnel is set up again after a short pause. T-Agent itself
 * is listed like any other app.
 *
 * With [EXTRA_CAPTURE] the same list picks the apps whose traffic HTTP/HTTPS capture inspects ("HTTP/HTTPS capture" in docs/design/android-vpn.md): no mode, no
 * app ticked means every app, and the list is kept on this phone only ([CaptureStore]); while capture is on, a change sets the tunnel up again.
 */
class AppsActivity : AppCompatActivity() {
    companion object {
        const val EXTRA_CAPTURE = "local.tagent.android.apps.CAPTURE"
    }

    private class Entry(val packageName: String, val label: String, val system: Boolean, val installed: Boolean)

    private lateinit var store: VpnStore
    private lateinit var adapter: Adapter
    private lateinit var listView: ListView
    private lateinit var hint: TextView
    private var base: String? = null
    private var selection = VpnApps.Selection.DEFAULT
    private var all: List<Entry> = emptyList()
    private var query = ""
    private var showSystem = false
    private var restartPending = false
    private var capture = false
    private lateinit var captureStore: CaptureStore
    private val restart = Runnable {
        restartPending = false
        MihomoVpnService.restart(this)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_apps)
        store = VpnStore(this)
        base = intent.getStringExtra(VpnActivity.EXTRA_BASE) ?: store.base
        captureStore = CaptureStore(this)
        capture = intent.getBooleanExtra(EXTRA_CAPTURE, false)
        selection = if (capture) VpnApps.selection(VpnApps.Mode.ALLOW, captureStore.settings.packages) else store.apps
        val toolbar = findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar)
        toolbar.setNavigationOnClickListener { finish() }
        if (capture) toolbar.setTitle(R.string.capture_apps)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.apps_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        hint = findViewById(R.id.apps_hint)
        listView = findViewById(R.id.apps_list)
        adapter = Adapter()
        listView.adapter = adapter
        listView.setOnItemClickListener { _, _, position, _ -> toggle(adapter.getItem(position)) }

        val modes = findViewById<RadioGroup>(R.id.apps_modes)
        if (capture) modes.visibility = View.GONE
        val ids = mapOf(VpnApps.Mode.ALL to R.id.apps_mode_all, VpnApps.Mode.ALLOW to R.id.apps_mode_allow, VpnApps.Mode.DENY to R.id.apps_mode_deny)
        modes.check(ids.getValue(selection.mode))
        modes.setOnCheckedChangeListener { _, checked ->
            val mode = ids.entries.first { it.value == checked }.key
            if (mode != selection.mode) change(selection.copy(mode = mode))
        }
        findViewById<EditText>(R.id.apps_search).addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                query = s?.toString()?.trim()?.lowercase(Locale.ROOT) ?: ""
                adapter.refresh()
            }
        })
        findViewById<SwitchMaterial>(R.id.apps_system).setOnCheckedChangeListener { _, checked ->
            showSystem = checked
            adapter.refresh()
        }
        show()
        Live.background {
            val found = loadApps()
            Live.post {
                all = found
                adapter.refresh()
            }
        }
    }

    override fun onStop() {
        // Leaving the screen does not lose a change that was waiting for its pause: the tunnel is set up again now.
        listView.removeCallbacks(restart)
        if (restartPending) restart.run()
        super.onStop()
    }

    /** The apps with a launcher entry (what Android shows the app of its own accord), and the selected ones that are not among them. */
    private fun loadApps(): List<Entry> {
        val pm = packageManager
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val found = LinkedHashMap<String, Entry>()
        for (info in pm.queryIntentActivities(launcher, 0)) {
            val app = info.activityInfo.applicationInfo
            if (app.packageName in found) continue
            val system = app.flags and ApplicationInfo.FLAG_SYSTEM != 0 && app.flags and ApplicationInfo.FLAG_UPDATED_SYSTEM_APP == 0
            found[app.packageName] = Entry(app.packageName, info.loadLabel(pm).toString(), system, true)
        }
        for (name in selection.packages) {
            if (name !in found) found[name] = Entry(name, name, false, false)
        }
        return found.values.sortedWith(compareBy({ it.label.lowercase(Locale.ROOT) }, { it.packageName }))
    }

    private fun icon(name: String): Drawable? = try { packageManager.getApplicationIcon(name) } catch (e: PackageManager.NameNotFoundException) { null }

    private fun show() {
        val listed = selection.mode != VpnApps.Mode.ALL
        listView.visibility = if (listed) View.VISIBLE else View.GONE
        findViewById<View>(R.id.apps_tools).visibility = if (listed) View.VISIBLE else View.GONE
        hint.text = if (capture) {
            if (selection.packages.isEmpty()) getString(R.string.capture_apps_all) else getString(R.string.vpn_apps_count, selection.packages.size)
        } else when (selection.mode) {
            VpnApps.Mode.ALL -> getString(R.string.vpn_apps_all_hint)
            VpnApps.Mode.ALLOW -> if (selection.packages.isEmpty()) getString(R.string.vpn_apps_allow_empty) else getString(R.string.vpn_apps_count, selection.packages.size)
            VpnApps.Mode.DENY -> getString(R.string.vpn_apps_count, selection.packages.size)
        } + if (!capture && VpnApps.carries(selection, packageName) && SelfRoute.remembered(VpnStore(this).selfOutsideVersion, BuildConfig.VERSION_CODE.toLong())) {
            "\n" + getString(R.string.vpn_self_outside_phone)
        } else ""
        adapter.refresh()
    }

    private fun toggle(entry: Entry) {
        change(VpnApps.toggle(selection, entry.packageName))
    }

    private fun change(next: VpnApps.Selection) {
        if (next == selection) return
        selection = next
        if (capture) {
            captureStore.settings = captureStore.settings.copy(packages = next.packages)
            show()
            if (!VpnRuntime.captureOn) return
        } else {
            VpnSync.saveApps(this, base, next)
            show()
        }
        // While the VPN is on, the tunnel is set up again once the person stops changing the list.
        listView.removeCallbacks(restart)
        restartPending = true
        listView.postDelayed(restart, 1500)
    }

    private inner class Adapter : BaseAdapter() {
        private var shown: List<Entry> = emptyList()

        fun refresh() {
            shown = all.filter { entry ->
                (showSystem || !entry.system || entry.packageName in selection.packages) &&
                    (query.isEmpty() || entry.label.lowercase(Locale.ROOT).contains(query) || entry.packageName.lowercase(Locale.ROOT).contains(query))
            }
            notifyDataSetChanged()
        }

        override fun getCount() = shown.size
        override fun getItem(position: Int) = shown[position]
        override fun getItemId(position: Int) = position.toLong()

        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val view = convertView ?: LayoutInflater.from(this@AppsActivity).inflate(R.layout.item_app, parent, false)
            val entry = shown[position]
            view.findViewById<TextView>(R.id.app_label).text = entry.label
            view.findViewById<TextView>(R.id.app_package).text = if (entry.installed) entry.packageName else getString(R.string.vpn_app_missing, entry.packageName)
            val image = view.findViewById<ImageView>(R.id.app_icon)
            image.setImageDrawable(if (entry.installed) icon(entry.packageName) else null)
            val box = view.findViewById<CheckBox>(R.id.app_check)
            box.isChecked = entry.packageName in selection.packages
            box.contentDescription = entry.label
            return view
        }
    }
}
