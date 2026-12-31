import AppKit
import AVFoundation
import Carbon.HIToolbox
import InputMethodKit
import TInputKit

/// Hold right Option to speak: the key, the microphone, the token, the provider and the capsule ("Voice input" in docs/design/input.md).
final class VoiceInput {
    /// Voice input of this Mac: it is tied to this computer's microphone, so it is not synced.
    static let enabledKey = "voiceInput"
    static var isEnabled: Bool {
        get { UserDefaults.standard.object(forKey: enabledKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: enabledKey) }
    }
    private static let longest = 300.0
    private static let longestWait = 40.0

    private var key = VoiceKey()
    private let capsule = VoiceCapsule()
    private var take: Take?
    private var holding: DispatchWorkItem?
    private var watching: Timer?

    /// A recording or its last words are under way, or the capsule says something.
    var showing: Bool { take != nil || capsule.isShown }
    var onShowingChange: () -> Void {
        get { capsule.onChange }
        set { capsule.onChange = newValue }
    }

    /// One recording.
    private final class Take: SpeechListener {
        weak var owner: VoiceInput?
        let client: IMKTextInput
        var words = VoiceText()
        var recorder: VoiceRecorder?
        var connection: SpeechConnection?
        var recognizer: SpeechRecognizer?
        /// Sound recorded before the token arrived.
        var early: [Data] = []
        var released = false

        init(client: IMKTextInput) { self.client = client }

        func speechReady() {}
        func speechResult(_ text: String, sentence: Int, final: Bool) {
            words.result(text, final: final)
            owner?.show(self)
        }
        func speechDone() { owner?.finish(self, problem: nil) }
        func speechFailed(_ failure: SpeechFailure) { owner?.finish(self, problem: .speech(failure)) }
    }

    /// True when the event is used up. `commitComposing` inserts the letters being composed before recording starts.
    func handle(_ input: KeyInput, client: IMKTextInput, commitComposing: @escaping () -> Void) -> Bool {
        if input.kind == .flagsChanged {
            perform(key.flagsChanged(keyCode: input.keyCode, modifiers: input.modifiers), client: client, commitComposing: commitComposing)
            return false
        }
        let (action, handled) = key.keyDown(keyCode: input.keyCode)
        perform(action, client: client, commitComposing: commitComposing)
        return handled
    }

    private func perform(_ action: VoiceKey.Action, client: IMKTextInput, commitComposing: @escaping () -> Void) {
        switch action {
        case .none:
            break
        case .arm:
            guard Self.isEnabled, take == nil else { return key.reset() }
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.key.held() else { return }
                // A click with the key held is not a request to speak.
                let clicked = [CGEventType.leftMouseDown, .rightMouseDown].contains {
                    CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) < VoiceKey.holdDelay
                }
                if clicked { return self.key.reset() }
                commitComposing()
                self.begin(client)
            }
            holding = work
            DispatchQueue.main.asyncAfter(deadline: .now() + VoiceKey.holdDelay, execute: work)
        case .disarm:
            holding?.cancel()
        case .release:
            release()
        case .cancel:
            cancel()
        case .commitNow:
            if let take { finish(take, problem: nil) }
        }
    }

    private func begin(_ client: IMKTextInput) {
        var line = NSRect.zero
        client.attributes(forCharacterIndex: 0, lineHeightRectangle: &line)
        // The key may have been let go, or the field left, before the app answered.
        guard take == nil, key.stillRecording() else { return }
        capsule.open(at: line)
        if IsSecureEventInputEnabled() { return refuse(.password) }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            break
        case .notDetermined:
            // Asked once; recording starts with the next press.
            AVCaptureDevice.requestAccess(for: .audio) { _ in }
            key.reset()
            return capsule.say(NSLocalizedString("Allow the microphone, then hold right Option again.", comment: "voice"))
        default:
            return refuse(.noPermission)
        }
        let take = Take(client: client)
        take.owner = self
        self.take = take
        let recorder = VoiceRecorder()
        take.recorder = recorder
        let started = recorder.start { [weak self, weak take] block, level in
            guard let self, let take, self.take === take else { return }
            self.capsule.level(CGFloat(level))
            self.feed(take, block)
        }
        if !started { return finish(take, problem: .microphone) }
        show(take)
        // A release that macOS does not report (the focus moved away) still ends the recording.
        let start = Date()
        watching = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self, self.key.state == .recording else { return }
            if !NSEvent.modifierFlags.contains(.option) || Date().timeIntervalSince(start) > Self.longest {
                self.perform(self.key.flagsChanged(keyCode: VoiceKey.keyCode, modifiers: []), client: client, commitComposing: {})
            }
        }
        EngineClient.speechToken { [weak self, weak take] answer in
            guard let self, let take, self.take === take else { return }
            self.connect(take, answer)
        }
    }

    private func connect(_ take: Take, _ answer: TokenAnswer) {
        guard case .config(let config) = answer, let url = URL(string: config.address) else {
            if case .problem(let problem) = answer { return finish(take, problem: problem) }
            return finish(take, problem: .engine(""))
        }
        let connection = SpeechConnection()
        let recognizer = SpeechRecognizer(config: config, socket: connection, scheduler: { delay, work in
            let item = DispatchWorkItem(block: work)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
            return { item.cancel() }
        }, listener: take)
        connection.recognizer = recognizer
        take.connection = connection
        take.recognizer = recognizer
        take.early.forEach { recognizer.sendAudio($0) }
        take.early = []
        if take.released { recognizer.finish() }
        connection.open(url)
    }

    private func feed(_ take: Take, _ block: Data) {
        if let recognizer = take.recognizer { return recognizer.sendAudio(block) }
        if take.early.count < 600 { take.early.append(block) }
    }

    private func release() {
        watching?.invalidate()
        guard let take else { return }
        take.released = true
        if let rest = take.recorder?.stop(), !rest.isEmpty { feed(take, rest) }
        take.recognizer?.finish()
        show(take)
        // A connection that never opens has no time-out of its own.
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.longestWait) { [weak self, weak take] in
            guard let self, let take else { return }
            self.finish(take, problem: .speech(SpeechFailure(.timeout)))
        }
    }

    private func show(_ take: Take) {
        guard self.take === take else { return }
        if take.released { capsule.waiting(take.words.text) } else { capsule.listening(take.words.text) }
    }

    /// Inserts what has arrived, and says what went wrong.
    fileprivate func finish(_ done: AnyObject, problem: VoiceProblem?) {
        guard let take, take === done else { return }
        stop()
        let words = take.words.text
        if !words.isEmpty, !IsSecureEventInputEnabled() {
            take.client.insertText(words, replacementRange: NSRange(location: NSNotFound, length: NSNotFound))
        }
        if let problem {
            capsule.say(Self.message(problem))
        } else {
            capsule.hide()
        }
    }

    private func refuse(_ problem: VoiceProblem) {
        key.reset()
        capsule.say(Self.message(problem))
    }

    /// Nothing is inserted.
    func cancel() {
        holding?.cancel()
        guard take != nil else { return key.reset() }
        stop()
        capsule.hide()
    }

    private func stop() {
        key.reset()
        holding?.cancel()
        watching?.invalidate()
        _ = take?.recorder?.stop()
        take?.recognizer?.close()
        take = nil
    }

    static func message(_ problem: VoiceProblem) -> String {
        func text(_ key: String) -> String { NSLocalizedString(key, comment: "voice") }
        switch problem {
        case .password: return text("Voice input is off in password fields.")
        case .noPermission: return text("T-Input may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone.")
        case .microphone: return text("The microphone cannot be used.")
        case .notConnected: return text("T-Agent is not running on this Mac.")
        case .offline: return text("No connection to T-Agent on this Mac.")
        case .unavailable: return text("T-Agent did not accept the request. Restart or update T-Agent.")
        case .notConfigured: return text("Voice input is not set up in T-Agent (Settings, Voice input).")
        case .engine(let detail): return String(format: text("T-Agent could not start voice input. %@"), detail)
        case .speech(let failure):
            switch failure.kind {
            case .connect, .closed, .timeout: return text("Cannot reach the speech service. Check the network.")
            case .key: return text("The speech service refused the key.")
            case .permission: return text("The speech service key has no permission for speech recognition.")
            case .notEnabled: return text("Speech recognition is not enabled for the account.")
            case .quota: return text("The speech service has no quota left.")
            case .busy: return text("The speech service is busy. Try again later.")
            case .service: return String(format: text("Speech recognition failed. %@"), failure.detail)
            }
        }
    }
}
