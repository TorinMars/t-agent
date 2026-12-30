package local.tagent.android.keyboard.ime

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.inputmethodservice.InputMethodService
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import local.tagent.android.keyboard.DictionaryFetch
import local.tagent.android.keyboard.KeyboardSettingsActivity
import local.tagent.android.keyboard.clip.ClipSender
import local.tagent.android.keyboard.core.SpeechFailure
import local.tagent.android.keyboard.core.VoiceProblem
import local.tagent.android.keyboard.core.VoiceSession
import local.tagent.android.keyboard.voice.BridgeClient
import local.tagent.android.keyboard.voice.MicPermissionActivity
import local.tagent.android.keyboard.voice.VoiceInput
import local.tagent.android.keyboard.voice.VoiceScreen
import local.tagent.android.keyboard.core.FetchState
import local.tagent.android.keyboard.core.Field
import local.tagent.android.keyboard.core.Host
import local.tagent.android.keyboard.core.KeyboardController
import local.tagent.android.keyboard.core.Language
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.RimeSession

/**
 * The keyboard. It logs nothing. What it sends: the audio of a held mic key, straight to the speech provider ([VoiceInput]), and a new copy, through
 * the app, to the shared clipboard ([ClipSender]) ("Voice input" and "Clipboard auto-send" in docs/design/input.md).
 */
class TInputService : InputMethodService(), Host, VoiceScreen {
    private var session: RimeSession? = null
    private var view: KeyboardView? = null
    private val controller = KeyboardController(this) { session }

    // The choice of Chinese or English belongs to this device.
    private val preferences by lazy { getSharedPreferences("keyboard", MODE_PRIVATE) }

    private val main = Handler(Looper.getMainLooper())
    private var overlay: VoiceOverlay? = null
    private var voice: VoiceInput? = null
    private var clips: ClipSender? = null

    // The switch "Voice input" as the app last answered it.
    @Volatile private var voiceOn = true

    private val mic = object : KeyView.HoldKey {
        private var pressed = false

        override fun down() {
            val problem = whyNot()
            if (problem != null) {
                if (problem == VoiceProblem.NO_PERMISSION) startActivity(Intent(this@TInputService, MicPermissionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                view?.say(voiceWords(problem, null, ""))
                return
            }
            controller.finishComposing()
            pressed = true
            voice?.press()
        }

        override fun move(upDp: Float) {
            if (pressed) voice?.slide(upDp)
        }

        // A screen reader has no hold: its first press starts, its second ends.
        override fun up(lifted: Boolean) {
            if (!pressed) {
                if (lifted && voice?.active != true) down()
                return
            }
            pressed = false
            if (lifted) voice?.release() else voice?.cancel()
        }
    }

    private fun whyNot(): VoiceProblem? = when {
        controller.field.secure -> VoiceProblem.PASSWORD
        controller.field.noLearning -> VoiceProblem.OFF_IN_FIELD
        !voiceOn -> VoiceProblem.SWITCHED_OFF
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED -> VoiceProblem.NO_PERMISSION
        else -> null
    }

    override fun listening(session: VoiceSession, level: Float) {
        overlay?.listening(session.text, level, session.cancelling)
    }

    override fun finishing(session: VoiceSession) {
        overlay?.finishing(session.text)
    }

    override fun finished(text: String) {
        overlay?.hide()
        if (text.isNotEmpty() && !controller.field.secure) commit(text)
    }

    override fun failed(problem: VoiceProblem?, failure: SpeechFailure?, detail: String, text: String) {
        // Words that did arrive are kept.
        finished(text)
        view?.say(voiceWords(problem, failure, detail))
    }

    private fun readSettings() = Thread {
        val on = BridgeClient.settings(this).first
        main.post { voiceOn = on }
    }.start()

    override fun onCreate() {
        super.onCreate()
        voice = VoiceInput(this, this)
        clips = ClipSender(this, preferences) { controller.field.secure }.also { it.start() }
        controller.restore(if (preferences.getBoolean("english", false)) Language.ENGLISH else Language.CHINESE)
        DictionaryFetch.listeners.add(dictionaryChanged)
        controller.onChange = {
            if (!controller.secure) preferences.edit().putBoolean("english", controller.language == Language.ENGLISH).apply()
            view?.render()
        }
        prepare()
    }

    // A download on the bar or the settings screen moved on: draw it, and once the engine is ready open the session, without leaving the field.
    private val dictionaryChanged: () -> Unit = {
        if (session == null && DictionaryFetch.state == FetchState.Idle) prepare()
        view?.render()
    }

    // Also asked at every new field without a session: the dictionary may have been downloaded since (the settings screen runs in this process).
    private fun prepare() = RimeHost.prepare(this) {
        if (session == null) session = RimeHost.newSession()
        session?.setLearning(!controller.field.noLearning)
        view?.render()
    }

    override fun onCreateInputView(): View {
        val keyboard = KeyboardView(
            this, controller, mic,
            onSettings = { startActivity(Intent(this, KeyboardSettingsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) },
            onHide = { requestHideSelf(0) },
            onDownload = { DictionaryFetch.start(this) },
        )
        view = keyboard
        val cover = VoiceOverlay(this)
        overlay = cover
        return VoiceFrame(this, keyboard, cover)
    }

    override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
        super.onStartInputView(info, restarting)
        readSettings()
        // A copy made while this process was not listening.
        clips?.look(late = true)
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        super.onFinishInputView(finishingInput)
        voice?.cancel()
    }

    // A keyboard that is not on screen must not record.
    override fun onWindowHidden() {
        super.onWindowHidden()
        voice?.cancel()
    }

    // The whole screen is never taken over in landscape: the field stays in view.
    override fun onEvaluateFullscreenMode() = false

    override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
        super.onStartInput(attribute, restarting)
        if (session == null) prepare()
        controller.start(Field.of(attribute.inputType, attribute.imeOptions))
        // Another field: what is being said is not for it.
        if (!restarting || controller.field.secure) voice?.cancel()
    }

    override fun onFinishInput() {
        super.onFinishInput()
        voice?.cancel()
        controller.start(Field())
    }

    override fun onDestroy() {
        DictionaryFetch.listeners.remove(dictionaryChanged)
        voice?.destroy()
        clips?.stop()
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
