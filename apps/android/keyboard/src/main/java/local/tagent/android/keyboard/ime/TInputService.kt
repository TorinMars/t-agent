package local.tagent.android.keyboard.ime

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.inputmethodservice.InputMethodService
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import local.tagent.android.keyboard.DictionaryFetch
import local.tagent.android.keyboard.EnglishHost
import local.tagent.android.keyboard.KeyboardSettingsActivity
import local.tagent.android.keyboard.clip.ClipSender
import local.tagent.android.keyboard.core.SpeechFailure
import local.tagent.android.keyboard.core.VoiceProblem
import local.tagent.android.keyboard.core.VoiceSession
import local.tagent.android.keyboard.voice.BridgeClient
import local.tagent.android.keyboard.voice.MicPermissionActivity
import local.tagent.android.keyboard.voice.VoiceInput
import local.tagent.android.keyboard.voice.VoiceScreen
import local.tagent.android.keyboard.words.LearnedWords
import local.tagent.android.keyboard.words.WordSyncRunner
import local.tagent.android.keyboard.core.FetchState
import local.tagent.android.keyboard.core.Field
import local.tagent.android.keyboard.core.Host
import local.tagent.android.keyboard.core.KeyboardController
import local.tagent.android.keyboard.core.Language
import local.tagent.android.keyboard.core.opensAnew
import local.tagent.android.keyboard.core.startLanguage
import local.tagent.android.keyboard.core.voiceOffered
import local.tagent.android.rime.RimeHost
import local.tagent.android.rime.RimeSession

/**
 * The keyboard. It logs nothing. What it sends: the audio while the space bar is held, straight to the speech provider ([VoiceInput]), and a new copy, through
 * the app, to the shared clipboard ([ClipSender]) ("Voice input" and "Clipboard auto-send" in docs/design/input.md).
 */
class TInputService : InputMethodService(), Host, VoiceScreen {
    private var session: RimeSession? = null
    private var view: KeyboardView? = null
    private val controller = KeyboardController(this, { EnglishHost.words }) { session }

    // The field the keyboard has been up on since it was last hidden.
    private var shownOn: String? = null

    // The choice of Chinese or English belongs to this device.
    private val preferences by lazy { getSharedPreferences("keyboard", MODE_PRIVATE) }

    private val main = Handler(Looper.getMainLooper())
    private var overlay: VoiceOverlay? = null
    private var voice: VoiceInput? = null
    private var clips: ClipSender? = null

    // The switch "Voice input" as the app last answered it.
    @Volatile private var voiceOn = true

    // Voice input, held on the space bar.
    private val speak = object : KeyView.HoldKey {
        private var pressed = false

        override val offered get() = voiceOffered(controller.field, voiceOn)

        override val recording get() = pressed && voice?.active == true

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

        override fun up(lifted: Boolean) {
            if (!pressed) return
            pressed = false
            if (lifted) voice?.release() else voice?.cancel()
        }

        override fun toggle() = if (recording) up(true) else down()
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

    // The app's main process keeps the settings; the start language is remembered here so that opening does not wait for it.
    private fun readSettings(opening: Boolean) = Thread {
        val settings = BridgeClient.settings(this)
        main.post {
            voiceOn = settings.voice
            // The space bar's mic mark follows the switch.
            view?.render()
            val start = settings.start ?: return@post
            if (start == preferences.getString("start", null)) return@post
            preferences.edit().putString("start", start).apply()
            // Changed since the last opening (tcli phone): still applies while nothing has been typed.
            if (opening && !controller.touched && !controller.composing) controller.open(startLanguage(start))
        }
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
        LearnedWords.composing = { controller.composing }
        prepare()
    }

    // A download on the bar or the settings screen moved on: draw it, and once the engine is ready open the session, without leaving the field.
    private val dictionaryChanged: () -> Unit = {
        if (session == null && DictionaryFetch.state == FetchState.Idle) prepare()
        if (DictionaryFetch.state !is FetchState.Downloading) prepareEnglish()
        view?.render()
    }

    private fun prepareEnglish() = EnglishHost.prepare(this) { view?.render() }

    // Also asked at every new field without a session: the dictionary may have been downloaded since (the settings screen runs in this process).
    private fun prepare() = RimeHost.prepare(this) {
        if (session == null) session = RimeHost.newSession()
        session?.setLearning(!controller.field.noLearning)
        view?.render()
    }

    override fun onCreateInputView(): View {
        val keyboard = KeyboardView(
            this, controller, speak,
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
        // All inputs of a web page share one id: the kind tells an address field from a text box.
        val kind = info.inputType and (InputType.TYPE_MASK_CLASS or InputType.TYPE_MASK_VARIATION)
        val field = "${info.packageName}/${info.fieldId}/$kind"
        val opening = opensAnew(shownOn, field)
        shownOn = field
        if (opening) controller.open(startLanguage(preferences.getString("start", null)))
        readSettings(opening)
        prepareEnglish()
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
        shownOn = null
        voice?.cancel()
        // Word sync, when one is due: the keyboard is put away, so nothing is being typed.
        if (!controller.composing) WordSyncRunner.maybeRun(this)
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

    override fun onUpdateSelection(oldSelStart: Int, oldSelEnd: Int, newSelStart: Int, newSelEnd: Int, candidatesStart: Int, candidatesEnd: Int) {
        super.onUpdateSelection(oldSelStart, oldSelEnd, newSelStart, newSelEnd, candidatesStart, candidatesEnd)
        controller.selectionChanged(newSelStart, newSelEnd, candidatesStart, candidatesEnd)
    }

    override fun compose(word: String) {
        currentInputConnection?.setComposingText(word, 1)
    }

    override fun finishWord() {
        currentInputConnection?.finishComposingText()
    }

    override fun onDestroy() {
        LearnedWords.composing = { false }
        DictionaryFetch.listeners.remove(dictionaryChanged)
        voice?.destroy()
        clips?.stop()
        session?.close()
        session = null
        super.onDestroy()
    }

    override fun commit(text: String) {
        currentInputConnection?.commitText(text, 1)
        // Only counted, to know when word sync is due.
        if (!controller.secure && !controller.field.noLearning) WordSyncRunner.typed(this)
    }

    // A key event also removes a selection and works in fields that are not ordinary text.
    override fun deleteBackward() = sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)

    // Arrow key events, so that it works in terminal apps too.
    override fun moveCursor(steps: Int) {
        val key = if (steps < 0) KeyEvent.KEYCODE_DPAD_LEFT else KeyEvent.KEYCODE_DPAD_RIGHT
        repeat(kotlin.math.abs(steps)) { sendDownUpKeyEvents(key) }
    }

    override fun enter(action: Int?) {
        if (action != null) currentInputConnection?.performEditorAction(action) else sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
    }
}
