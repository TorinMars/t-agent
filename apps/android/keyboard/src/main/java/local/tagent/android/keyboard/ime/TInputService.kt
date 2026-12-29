package local.tagent.android.keyboard.ime

import android.content.Intent
import android.inputmethodservice.InputMethodService
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import local.tagent.android.keyboard.KeyboardSettingsActivity
import local.tagent.android.keyboard.core.Field
import local.tagent.android.keyboard.core.Host
import local.tagent.android.keyboard.core.KeyboardController
import local.tagent.android.keyboard.core.Language
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.RimeSession

/** The keyboard. It logs nothing and sends nothing. */
class TInputService : InputMethodService(), Host {
    private var session: RimeSession? = null
    private var view: KeyboardView? = null
    private val controller = KeyboardController(this) { session }

    // The choice of Chinese or English belongs to this device.
    private val preferences by lazy { getSharedPreferences("keyboard", MODE_PRIVATE) }

    override fun onCreate() {
        super.onCreate()
        controller.restore(if (preferences.getBoolean("english", false)) Language.ENGLISH else Language.CHINESE)
        controller.onChange = {
            if (!controller.secure) preferences.edit().putBoolean("english", controller.language == Language.ENGLISH).apply()
            view?.render()
        }
        prepare()
    }

    // Also asked at every new field: the dictionary may have been downloaded since (the settings screen runs in this process).
    private fun prepare() = RimeHost.prepare(this) {
        if (session == null) session = RimeHost.newSession()
        session?.setLearning(!controller.field.noLearning)
        view?.render()
    }

    override fun onCreateInputView(): View = KeyboardView(
        this, controller,
        onSettings = { startActivity(Intent(this, KeyboardSettingsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) },
        onHide = { requestHideSelf(0) },
    ).also { view = it }

    // The whole screen is never taken over in landscape: the field stays in view.
    override fun onEvaluateFullscreenMode() = false

    override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
        super.onStartInput(attribute, restarting)
        if (RimeHost.state == RimeHost.State.MISSING) prepare()
        controller.start(Field.of(attribute.inputType, attribute.imeOptions))
    }

    override fun onFinishInput() {
        super.onFinishInput()
        controller.start(Field())
    }

    override fun onDestroy() {
        session?.close()
        session = null
        super.onDestroy()
    }

    override fun commit(text: String) {
        currentInputConnection?.commitText(text, 1)
    }

    // A key event also removes a selection and works in fields that are not ordinary text.
    override fun deleteBackward() = sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)

    override fun enter(action: Int?) {
        if (action != null) currentInputConnection?.performEditorAction(action) else sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
    }
}
