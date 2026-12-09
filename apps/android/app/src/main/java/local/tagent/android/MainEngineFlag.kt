package local.tagent.android

import android.content.Context
import local.tagent.android.core.EngineStore
import local.tagent.android.core.MainEngineOnly

/**
 * Notes what the engine answered a call of the app (the notification poll, the update check, the VPN, the skip rules) in
 * [EngineStore.mainEngineOnly] ([MainEngineOnly.next]): App settings then shows "Sign in to the main engine <name>" ("Signed in to another engine"
 * in docs/design/android-app.md). Safe from any thread.
 */
object MainEngineFlag {
    /** Returns the main engine's name when this answer was the refusal, else null. */
    fun note(context: Context, answer: HttpAnswer?): String? {
        val store = EngineStore(PrefsStore(context.applicationContext))
        val before = store.mainEngineOnly
        val after = MainEngineOnly.next(before, answer?.status, answer?.body)
        if (after != before) store.mainEngineOnly = after
        return MainEngineOnly.nameOf(answer?.status, answer?.body)
    }
}
