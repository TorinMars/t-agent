package local.tagent.android

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import local.tagent.android.core.Calls
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Notice

/**
 * The call screen of a strong alert ("Calls" in "Notifications" of docs/design/android-app.md): the full-screen intent of the call notification. It shows
 * over the lock screen and turns the screen on, and has two round buttons, Open (answers: the app opens the item, after its lock) and Dismiss (stops the
 * ringing). While the phone is locked it shows only "T-Agent needs you" and the title; the text of the notice shows on an unlocked phone. It follows
 * [CallRinger]: it closes itself when the call ends (handled, replaced by a new status of the item, or over) and shows a replacing call.
 */
class IncomingCallActivity : AppCompatActivity() {
    private lateinit var store: EngineStore
    private lateinit var title: TextView
    private lateinit var text: TextView
    private lateinit var engine: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        showOverLockScreen()
        Edge.enable(this)
        setContentView(R.layout.activity_incoming_call)
        store = EngineStore(PrefsStore(this))
        title = findViewById(R.id.call_title)
        text = findViewById(R.id.call_text)
        engine = findViewById(R.id.call_engine)
        val root = findViewById<View>(R.id.call_root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(bars.left + dp(24), bars.top + dp(24), bars.right + dp(24), bars.bottom + dp(24))
            WindowInsetsCompat.CONSUMED
        }
        findViewById<View>(R.id.call_open).setOnClickListener { open() }
        findViewById<View>(R.id.call_dismiss).setOnClickListener { dismiss() }
        // Back is Dismiss: a call screen that stays behind a ringing phone would hide that the alert is still going.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = dismiss()
        })
        showOrEnd()
    }

    // Nothing rings in this process (Android restarted it while the call notification stayed): the notification is stopped and the screen closes.
    private fun showOrEnd() {
        val call = CallRinger.current
        if (call != null) {
            show(call)
            return
        }
        CallRinger.dismiss(this)
        finish()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        showOrEnd()
    }

    override fun onStart() {
        super.onStart()
        CallRinger.listener = { call -> if (call == null) finish() else show(call) }
    }

    override fun onStop() {
        CallRinger.listener = null
        super.onStop()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    @Suppress("DEPRECATION")
    private fun showOverLockScreen() {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private fun locked(): Boolean = (getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked

    private fun show(call: Notice) {
        title.text = call.title.ifEmpty { getString(R.string.app_name) }
        val body = call.text.ifEmpty { call.from ?: "" }
        text.text = body
        text.visibility = if (Calls.textVisible(locked()) && body.isNotEmpty()) View.VISIBLE else View.GONE
        val name = call.from ?: store.engine?.name
        engine.text = name?.let { getString(R.string.call_from, it) } ?: ""
        engine.visibility = if (name == null) View.GONE else View.VISIBLE
    }

    /**
     * Open: the app opens the item (the app lock comes first) and the ringing stops. On a locked phone Android asks the person to unlock first; if they
     * do not, the call keeps ringing on this screen.
     */
    private fun open() {
        val call = CallRinger.current ?: run {
            finish()
            return
        }
        val intent = Notifier(this).answerIntent(call, CallRinger.addresses)
        val start = {
            CallRinger.dismiss(this)
            startActivity(intent)
            finish()
        }
        val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        if (!keyguard.isKeyguardLocked) {
            start()
            return
        }
        keyguard.requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = start()
            },
        )
    }

    private fun dismiss() {
        CallRinger.dismiss(this)
        finish()
    }
}
