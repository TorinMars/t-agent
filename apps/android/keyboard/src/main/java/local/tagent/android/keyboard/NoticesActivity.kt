package local.tagent.android.keyboard

import android.os.Bundle
import android.widget.ScrollView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import local.tagent.android.keyboard.ime.dp
import local.tagent.android.keyboard.ime.label

/** The licence notices of the keyboard's libraries, written by rime/native/build.py from the pinned sources. */
class NoticesActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = getString(R.string.input_notices_title)
        val text = runCatching { assets.open("licenses/input-notices.txt").bufferedReader().use { it.readText() } }
            .getOrElse { getString(R.string.input_notices_missing) }
            .let { getString(R.string.input_notices_frequency) + "\n\n" + it }
        val view = label(text, 11f, R.color.input_text).apply {
            typeface = android.graphics.Typeface.MONOSPACE
            setTextIsSelectable(true)
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        val scroll = ScrollView(this).apply { addView(view) }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
    }
}
