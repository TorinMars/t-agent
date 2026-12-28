package local.tagent.android.core

// The page's reading aloud with the phone's text-to-speech engine, without the platform: the engine is made at the first question, the readings are kept
// apart by their ids (a new one replaces the one being read, and every id gets one end or error, never two), and what the engine does comes in through [SpeechDriver].
// Pure Kotlin (no android.*), covered by SpeechControllerTest; SpeechBridge.kt is the driver on Android. Everything runs on the main thread.

/** What the controller needs of the phone. */
interface SpeechDriver {
    /** Whether any text-to-speech engine is installed (asked before one is made: a bound engine costs memory). */
    fun hasEngine(): Boolean

    /** Makes the engine; [done] gets whether it started. Called once per attempt. */
    fun create(done: (Boolean) -> Unit)

    /** The engine's answer of `isLanguageAvailable` for a language tag (0 or more can read; -1 missing data; -2 not supported). */
    fun availability(tag: String): Int

    /** The name of the engine's voice (may be empty). */
    fun voiceName(): String

    /** Sets the engine to the language tag and gives the voice's name (may be empty); null when the engine does not take the language. */
    fun voiceFor(tag: String): String?

    /** Starts reading and drops what was being read; false when the engine refuses. The events come back through [SpeechController]. */
    fun speak(id: String, text: String, tag: String, rate: Double): Boolean
    fun stopSpeaking()

    /** Lets the engine go (also one that did not start). */
    fun shutdown()
    fun requestFocus()
    fun abandonFocus()
    fun openSettings()
    fun schedule(delayMs: Long, run: () -> Unit)

    /** One line of the log (never the spoken text, only its length). */
    fun log(line: String)
}

class SpeechController(private val driver: SpeechDriver, private val send: (String) -> Unit) {
    private enum class State { NONE, CREATING, READY, FAILED }

    private var state = State.NONE
    private var attempt = 0
    private val waiting = ArrayList<SpeechCommand>()
    private var current: String? = null

    /** Whether the engine was last set to Chinese: its voice is then not the one an English status names. */
    private var chinese = false

    /** One message of the page (its text as it came). */
    fun onMessage(body: String?) {
        val command = SpeechMessages.parse(body)
        if (command == null) {
            driver.log("message refused")
            return
        }
        onCommand(command)
    }

    /** One command of the page, already read ([SpeechMessages.parse]). */
    fun onCommand(command: SpeechCommand) {
        when (command) {
            SpeechCommand.Settings -> {
                driver.log("settings")
                driver.openSettings()
            }
            SpeechCommand.Stop -> {
                driver.log("stop")
                stop(true)
            }
            is SpeechCommand.Status -> ask(command)
            is SpeechCommand.Speak -> ask(command)
        }
    }

    /** The engine began to read [id] (called by the driver). */
    fun onStarted(id: String) {
        if (id != current) return
        driver.log("event id=$id start")
        send(SpeechMessages.event(id, "start"))
    }

    /** The engine read [id] to its end. */
    fun onDone(id: String) {
        if (id != current) return
        finish(id, "end", "")
    }

    /** The engine could not read [id], or it was stopped ([code] "interrupted"). */
    fun onFailed(id: String, code: String) {
        if (id != current) return
        finish(id, "error", code)
    }

    /** What is being read stops and nothing is said to the page (it was replaced or went away). */
    fun pageChanged() = stop(false)

    /** The WebView is gone: stop, let the engine go and forget the questions waiting. A later question makes the engine again. */
    fun shutdown() {
        stop(false)
        waiting.clear()
        attempt += 1
        state = State.NONE
        driver.shutdown()
        driver.log("engine shut down")
    }

    private fun ask(command: SpeechCommand) {
        if (!driver.hasEngine()) {
            if (state != State.NONE) {
                stop(false)
                attempt += 1
                state = State.NONE
                driver.shutdown()
            }
            answer(command, SpeechMessages.decide(false, false, false, "", langOf(command)))
            return
        }
        when (state) {
            State.READY -> run(command)
            State.CREATING -> queue(command)
            State.NONE, State.FAILED -> {
                queue(command)
                create()
            }
        }
    }

    private fun queue(command: SpeechCommand) {
        if (command is SpeechCommand.Speak) dropWaitingSpeaks()
        waiting.add(command)
    }

    private fun dropWaitingSpeaks() {
        val old = waiting.filterIsInstance<SpeechCommand.Speak>()
        waiting.removeAll(old)
        for (speak in old) send(SpeechMessages.event(speak.id, "error", "interrupted"))
    }

    private fun create() {
        state = State.CREATING
        chinese = false
        attempt += 1
        val mine = attempt
        driver.log("engine create")
        driver.schedule(INIT_TIMEOUT_MS) { if (mine == attempt && state == State.CREATING) failed() }
        driver.create { ok ->
            if (mine == attempt && state == State.CREATING) {
                if (ok) {
                    state = State.READY
                    drain()
                } else {
                    failed()
                }
            }
        }
    }

    private fun failed() {
        state = State.FAILED
        attempt += 1
        driver.shutdown()
        driver.log("engine init failed")
        drain()
    }

    private fun drain() {
        val commands = ArrayList(waiting)
        waiting.clear()
        for (command in commands) {
            if (state == State.READY) run(command) else answer(command, SpeechMessages.decide(true, false, false, "", langOf(command)))
        }
    }

    /** The answer to a command when no engine can read: a status, or the error of a reading. */
    private fun answer(command: SpeechCommand, status: SpeechStatus) {
        when (command) {
            is SpeechCommand.Status -> sendStatus(status)
            is SpeechCommand.Speak -> {
                driver.log("event id=${command.id} error ${status.reason}")
                send(SpeechMessages.event(command.id, "error", status.reason ?: "error"))
            }
            else -> {}
        }
    }

    private fun run(command: SpeechCommand) {
        when (command) {
            is SpeechCommand.Status -> sendStatus(statusOf(command.lang))
            is SpeechCommand.Speak -> speak(command)
            else -> {}
        }
    }

    private fun langOf(command: SpeechCommand): String? = (command as? SpeechCommand.Status)?.lang

    /** The status of a ready engine. A question that names no language is about English and leaves the engine's voice as it is, unless that is a Chinese one. */
    private fun statusOf(lang: String?): SpeechStatus {
        val tag = SpeechMessages.chooseLocale(lang ?: SpeechMessages.LANG_US, driver::availability)
        val voice = when {
            tag == null -> null
            lang == null && !chinese -> driver.voiceName()
            else -> {
                chinese = SpeechMessages.isChinese(tag)
                // An English question without a language stays "available" whatever the engine says here.
                driver.voiceFor(tag) ?: if (lang == null) "" else null
            }
        }
        return SpeechMessages.decide(true, true, voice != null, voice ?: "", lang)
    }

    private fun sendStatus(status: SpeechStatus) {
        val lang = status.lang?.let { " lang=$it" } ?: ""
        driver.log("status$lang available=${status.available} reason=${status.reason ?: ""} voice=${status.voice}")
        send(SpeechMessages.status(status))
    }

    private fun speak(command: SpeechCommand.Speak) {
        val old = current
        if (old != null) {
            current = null
            driver.stopSpeaking()
            driver.log("event id=$old error interrupted")
            send(SpeechMessages.event(old, "error", "interrupted"))
        }
        val refuse = { code: String ->
            driver.abandonFocus()
            driver.log("event id=${command.id} error $code")
            send(SpeechMessages.event(command.id, "error", code))
        }
        if (command.text.isEmpty()) {
            refuse("empty")
            return
        }
        val tag = SpeechMessages.chooseLocale(command.lang, driver::availability)
        if (tag == null) {
            refuse(if (command.lang == SpeechMessages.LANG_ZH) SpeechReason.NO_VOICE else SpeechReason.NO_ENGLISH)
            return
        }
        driver.log("speak id=${command.id} length=${command.text.length} lang=$tag rate=${command.rate}")
        current = command.id
        chinese = SpeechMessages.isChinese(tag)
        driver.requestFocus()
        if (!driver.speak(command.id, command.text, tag, command.rate)) {
            current = null
            refuse("error")
        }
    }

    private fun finish(id: String, event: String, code: String) {
        current = null
        driver.abandonFocus()
        driver.log("event id=$id $event $code".trimEnd())
        send(SpeechMessages.event(id, event, code))
    }

    private fun stop(tell: Boolean) {
        val speaks = waiting.filterIsInstance<SpeechCommand.Speak>()
        waiting.removeAll(speaks)
        if (tell) for (speak in speaks) send(SpeechMessages.event(speak.id, "error", "interrupted"))
        val id = current ?: return
        current = null
        driver.stopSpeaking()
        driver.abandonFocus()
        if (tell) {
            driver.log("event id=$id error interrupted")
            send(SpeechMessages.event(id, "error", "interrupted"))
        }
    }

    private companion object {
        /** An engine that never answers its start is given up after this long. */
        const val INIT_TIMEOUT_MS = 8000L
    }
}
