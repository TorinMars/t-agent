import AppKit
import Carbon.HIToolbox
import InputMethodKit
import os
import TInputKit

/// One per text field of each application (named in Info.plist).
@objc(TInputController)
final class TInputController: IMKInputController {
    private let handler = KeyHandler(engine: AppContext.shared.makeEngine(), modes: AppContext.shared.modes)
    private var shiftDownAt: TimeInterval = 0
    private static let shiftLog = Logger(subsystem: "com.torinmars.inputmethod.TInput", category: "shift")
    private(set) var composing = false
    private var appNoted = false
    /// Counts the changes of the composing state shown to the app.
    private var revision = 0

    override func recognizedEvents(_ sender: Any!) -> Int {
        Int(NSEvent.EventTypeMask([.keyDown, .flagsChanged]).rawValue)
    }

    override func handle(_ event: NSEvent!, client sender: Any!) -> Bool {
        guard let event, let client = sender as? IMKTextInput else { return false }
        AppContext.shared.active = self
        AppContext.shared.modeLabel.used(self)
        // A field can get events with no activation, right after T-Input started.
        if !appNoted { noteApp(client) }
        if event.type == .flagsChanged {
            traceShift(event, client: client)
            noteMouse(event)
        }
        let key = input(from: event)
        let used = AppContext.shared.voice.handle(key, client: client) { [weak self] in self?.commitForVoice() }
        if used { return true }
        let result = handler.handle(key, secure: IsSecureEventInputEnabled())
        apply(result, to: client)
        return result.handled
    }

    private func input(from event: NSEvent) -> KeyInput {
        var modifiers: Modifiers = []
        let flags = event.modifierFlags
        if flags.contains(.shift) { modifiers.insert(.shift) }
        if flags.contains(.control) { modifiers.insert(.control) }
        if flags.contains(.option) { modifiers.insert(.option) }
        if flags.contains(.command) { modifiers.insert(.command) }
        if flags.contains(.capsLock) { modifiers.insert(.capsLock) }
        // Only key events have characters; asking a modifier change for them raises.
        let isKey = event.type == .keyDown
        return KeyInput(kind: isKey ? .keyDown : .flagsChanged, keyCode: Int(event.keyCode),
                        characters: isKey ? event.characters ?? "" : "",
                        plainCharacters: isKey ? event.charactersIgnoringModifiers ?? "" : "",
                        modifiers: modifiers, time: event.timestamp)
    }

    /// Off unless the user default `traceShift` is true (apps/input-macos/README.md): the Shift keys only,
    /// to read the order in which an application delivers them. Never in a password field.
    private func traceShift(_ event: NSEvent, client: IMKTextInput) {
        guard event.keyCode == 56 || event.keyCode == 60,
              UserDefaults.standard.bool(forKey: "traceShift"), !IsSecureEventInputEnabled() else { return }
        let code = Int(event.keyCode)
        // "down" means a Shift is held after this change.
        let state = event.modifierFlags.contains(.shift) ? "down" : "up"
        let time = String(format: "%.6f", event.timestamp)
        let app = client.bundleIdentifier() ?? "unknown"
        Self.shiftLog.notice("key \(code, privacy: .public) \(state, privacy: .public) at \(time, privacy: .public) in \(app, privacy: .public)")
    }

    /// Shift held for a mouse click is not a tap of Shift.
    private func noteMouse(_ event: NSEvent) {
        if event.modifierFlags.contains(.shift) {
            shiftDownAt = event.timestamp
            return
        }
        let held = event.timestamp - shiftDownAt
        let clicked = [CGEventType.leftMouseDown, .rightMouseDown, .otherMouseDown].contains {
            CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0) < held
        }
        if clicked { handler.mouseUsed() }
    }

    /// The next key can be handled while a call into the app waits, so after each one an older composition is dropped.
    private func apply(_ result: KeyResult, to client: IMKTextInput) {
        if result.changed { revision += 1 }
        let mine = revision
        let nowhere = NSRange(location: NSNotFound, length: NSNotFound)
        if let commit = result.commit {
            client.insertText(commit, replacementRange: nowhere)
            // Only counted, to know when word sync is due.
            AppContext.shared.words.typed()
        }
        guard result.changed, mine == revision else { return }
        let composition = result.composition
        composing = composition != nil
        AppContext.shared.modeLabel.refresh()
        AppContext.shared.update.refresh()
        let preedit = composition?.preedit ?? ""
        let marked = NSAttributedString(string: preedit, attributes: [.underlineStyle: NSUnderlineStyle.single.rawValue])
        client.setMarkedText(marked, selectionRange: NSRange(location: composition?.cursor ?? 0, length: 0),
                             replacementRange: nowhere)
        guard mine == revision else { return }
        guard let composition, !composition.candidates.isEmpty else {
            AppContext.shared.panel.hide()
            return
        }
        var line = NSRect.zero
        client.attributes(forCharacterIndex: 0, lineHeightRectangle: &line)
        guard mine == revision else { return }
        AppContext.shared.panel.show(composition, at: line, owner: self)
    }

    /// Which app has this field, for the restart after an update: its bundle identifier, nothing else.
    private func noteApp(_ client: IMKTextInput) {
        appNoted = true
        AppContext.shared.update.use(client.bundleIdentifier())
    }

    /// Speech starts after what is being composed: the first candidate is taken.
    private func commitForVoice() {
        if composing { selectCandidate(at: 0) }
    }

    private var currentClient: IMKTextInput? { client() }

    func selectCandidate(at index: Int) {
        if let client = currentClient { apply(handler.selectCandidate(at: index), to: client) }
    }

    func changePage(backward: Bool) {
        if let client = currentClient { apply(handler.changePage(backward: backward), to: client) }
    }

    func switchMode(to mode: InputMode) {
        let result = handler.switchMode(to: mode)
        if let client = currentClient { apply(result, to: client) }
    }

    override func activateServer(_ sender: Any!) {
        super.activateServer(sender)
        AppContext.shared.active = self
        // Another app or field starts in English; before the menu and the label, which show the mode.
        if AppContext.shared.fields.activated(field: ObjectIdentifier(self).hashValue, at: ProcessInfo.processInfo.systemUptime) {
            AppContext.shared.modes.set(.english)
        }
        if let client = sender as? IMKTextInput { noteApp(client) }
        // Keys arrive as on a US keyboard, whatever the person's Latin layout is.
        (sender as? IMKTextInput)?.overrideKeyboard(withKeyboardNamed: "com.apple.keylayout.ABC")
        AppContext.shared.inputMenu.show()
        AppContext.shared.modeLabel.used(self)
    }

    override func deactivateServer(_ sender: Any!) {
        AppContext.shared.fields.left(field: ObjectIdentifier(self).hashValue, at: ProcessInfo.processInfo.systemUptime)
        AppContext.shared.voice.cancel()
        commitComposition(sender)
        AppContext.shared.panel.hide()
        AppContext.shared.inputMenu.hideSoon()
        AppContext.shared.modeLabel.left(self)
        super.deactivateServer(sender)
        // Word sync, when one is due: the text field is left, so nothing is being typed.
        composing = false
        AppContext.shared.words.maybeSync()
    }

    func commitForRestart() { commitComposition(client()) }

    override func commitComposition(_ sender: Any!) {
        if let client = sender as? IMKTextInput { apply(handler.commitRaw(), to: client) }
    }

    // The system's input menu; T-Agent.app's menu shows the same entries.
    override func menu() -> NSMenu! {
        let menu = AppContext.shared.inputMenu.makeMenu(target: self, pinyin: #selector(choosePinyin(_:)),
                                                        english: #selector(chooseEnglish(_:)), voice: #selector(toggleVoice(_:)))
        AppContext.shared.words.addItems(to: menu, target: self, actions: Words.Actions(
            sync: #selector(toggleWordSync(_:)), now: #selector(syncWords(_:)), export: #selector(exportWords(_:)), load: #selector(importWords(_:)),
            devices: #selector(wordDevices(_:)), clear: #selector(clearWords(_:)), wipe: #selector(wipeWords(_:))))
        if AppContext.shared.update.waiting {
            menu.addItem(.separator())
            let item = NSMenuItem(title: SelfUpdate.menuTitle, action: #selector(restartForUpdate(_:)), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        return menu
    }

    @objc private func restartForUpdate(_ sender: Any?) { AppContext.shared.update.open() }
    @objc private func choosePinyin(_ sender: Any?) { switchMode(to: .chinese) }
    @objc private func chooseEnglish(_ sender: Any?) { switchMode(to: .english) }
    @objc private func toggleVoice(_ sender: Any?) {
        VoiceInput.isEnabled.toggle()
        AppContext.shared.inputMenu.changed()
    }
    @objc private func toggleWordSync(_ sender: Any?) { AppContext.shared.words.toggleSync() }
    @objc private func syncWords(_ sender: Any?) { AppContext.shared.words.syncNow() }
    @objc private func exportWords(_ sender: Any?) { AppContext.shared.words.exportFile() }
    @objc private func importWords(_ sender: Any?) { AppContext.shared.words.importFile() }
    @objc private func wordDevices(_ sender: Any?) { AppContext.shared.words.removeDevice() }
    @objc private func clearWords(_ sender: Any?) { AppContext.shared.words.clear() }
    @objc private func wipeWords(_ sender: Any?) { AppContext.shared.words.deleteOnAgent() }
}
