package local.tagent.android

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import local.tagent.android.core.Json

/**
 * Open source notices ("Open source" in docs/design/android-vpn.md): what the VPN's core is (tagent-core: mihomo unmodified plus the capture), that it runs as its own
 * program, where its exact source is, and the full text of its licence (GPL-3.0). The notice and the licence text are packed into the app by
 * scripts/android-app/build-core.js with the core they describe.
 */
class OpenSourceActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Edge.enable(this)
        setContentView(R.layout.activity_settings)
        val toolbar = findViewById<com.google.android.material.appbar.MaterialToolbar>(R.id.toolbar)
        toolbar.setTitle(R.string.vpn_open_source)
        toolbar.setNavigationOnClickListener { finish() }
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settings_root)) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        val list = findViewById<LinearLayout>(R.id.settings_list)
        val pad = (16 * resources.displayMetrics.density).toInt()

        fun text(value: String, style: Int = com.google.android.material.R.style.TextAppearance_MaterialComponents_Body2, mono: Boolean = false): TextView {
            val view = TextView(this)
            view.setTextAppearance(style)
            view.setTextColor(getColor(R.color.on_surface))
            view.setPadding(pad, pad / 2, pad, pad / 2)
            view.text = value
            view.setTextIsSelectable(true)
            if (mono) {
                view.typeface = android.graphics.Typeface.MONOSPACE
                view.textSize = 11f
            }
            list.addView(view)
            return view
        }

        val info = try {
            Json.parse(assets.open("licenses/tagent-core.json").bufferedReader().use { it.readText() }) as? Map<*, *>
        } catch (e: Exception) {
            null
        }
        val version = info?.get("version") as? String ?: "?"
        val mihomo = info?.get("mihomo") as? String ?: "?"
        text(getString(R.string.vpn_oss_intro, version, mihomo), com.google.android.material.R.style.TextAppearance_MaterialComponents_Subtitle1)
        text(getString(R.string.vpn_oss_unmodified))
        for ((label, key) in listOf(R.string.vpn_oss_source to "source_url", R.string.vpn_oss_mihomo_source to "mihomo_source_url", R.string.vpn_oss_archive to "mihomo_source_archive_url")) {
            val address = info?.get(key) as? String ?: continue
            val link = text(getString(label) + "\n" + address)
            link.setTextColor(getColor(R.color.primary))
            link.setOnClickListener { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address))) }
        }
        text(getString(R.string.vpn_oss_other))
        text(getString(R.string.vpn_oss_license), com.google.android.material.R.style.TextAppearance_MaterialComponents_Subtitle2)
        val license = try {
            assets.open("licenses/tagent-core-GPL-3.0.txt").bufferedReader().use { it.readText() }
        } catch (e: Exception) {
            getString(R.string.vpn_oss_license_missing)
        }
        text(license, mono = true)
        list.visibility = View.VISIBLE
    }
}
