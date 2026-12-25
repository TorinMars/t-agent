package local.tagent.android

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.webkit.CookieManager
import android.widget.Toast
import local.tagent.android.core.AskActionId
import local.tagent.android.core.Asks
import local.tagent.android.core.EngineStore
import local.tagent.android.core.Notices

/**
 * A button of a notification that needs nothing more from the person (Confirm, Handled, Mark as done: "Notifications" in docs/design/android-app.md):
 * asks the engine to do it, without opening the app. Success removes the notification; otherwise it stays and a short notice says to open T-Attention
 * (the engine's own message is not shown).
 */
class AskActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_ACT = "local.tagent.android.ASK_ACT"
        const val EXTRA_KEY = "local.tagent.android.ASK_KEY"
        const val EXTRA_ACTION = "local.tagent.android.ASK_ACTION"
        const val EXTRA_NOTIFICATION = "local.tagent.android.ASK_NOTIFICATION"

        /** How long an answer is waited for, after at most 6 s to connect (HttpCall). */
        private const val READ_TIMEOUT_MS = 8_000
    }

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_ACT) return
        val key = intent.getStringExtra(EXTRA_KEY) ?: return
        val action = AskActionId.values().firstOrNull { it.inBackground && it.wire == intent.getStringExtra(EXTRA_ACTION) } ?: return
        val notification = intent.getIntExtra(EXTRA_NOTIFICATION, 0)
        if (!Asks.isPageKey(key) || notification == 0) return
        val app = context.applicationContext
        val pending = goAsync()
        Live.background {
            val done = try {
                send(app, key, action)
            } catch (e: RuntimeException) {
                false
            }
            Live.post {
                if (done) Notifier(app).cancelItem(notification) else Toast.makeText(AppLocale.texts(app), R.string.ask_action_failed, Toast.LENGTH_LONG).show()
                pending.finish()
            }
        }
    }

    /** The same address, login and client as the long poll. */
    private fun send(context: Context, key: String, action: AskActionId): Boolean {
        val store = EngineStore(PrefsStore(context))
        val base = store.notifyBase ?: store.engine?.primaryUrl ?: return false
        val answer = HttpCall(
            "POST", Notices.actUrl(base, key), CookieManager.getInstance().getCookie(base), "T-AgentAndroid/" + BuildConfig.VERSION_NAME,
            mapOf("X-Requested-With" to "XMLHttpRequest"), readTimeoutMs = READ_TIMEOUT_MS, maxBytes = 64 * 1024,
            jsonBody = "{\"action\":\"${action.wire}\"}",
        ).execute()
        return answer?.status == 200
    }
}
