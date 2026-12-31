public enum InputMode: Equatable {
    case chinese
    case english
}

/// The Chinese or English mode, one for the whole input method. A newly started T-Input types English, as the Android
/// keyboard does; a chosen mode holds until the next app or text field (`FieldReset`) and is not stored.
public final class ModeState {
    public private(set) var mode: InputMode = .english
    public var onChange: ((InputMode) -> Void)?

    public init() {}

    public func set(_ mode: InputMode) {
        guard mode != self.mode else { return }
        self.mode = mode
        onChange?(mode)
    }

    public func toggle() { set(mode == .chinese ? .english : .chinese) }
}

/// What the app has to do after an event.
public struct KeyResult: Equatable {
    /// The event was used and must not reach the application.
    public var handled = false
    /// Text to insert.
    public var commit: String?
    /// The new composing state; nil means there is none. Only meaningful when `changed`.
    public var composition: Composition?
    public var changed = false

    public init() {}
}

/// The key handling of one text field.
public final class KeyHandler {
    private let engine: InputEngine
    private let modes: ModeState
    private var shift = ShiftTap()
    private var composing = false

    public init(engine: InputEngine, modes: ModeState) {
        self.engine = engine
        self.modes = modes
    }

    /// A mouse button was used since the last event.
    public func mouseUsed() { shift.cancel() }

    /// `secure` is a password field: the engine sees nothing there.
    public func handle(_ input: KeyInput, secure: Bool) -> KeyResult {
        if secure {
            shift.cancel()
            return abandon()
        }
        if input.kind == .flagsChanged {
            return shift.flagsChanged(input) ? switchMode(to: modes.mode == .chinese ? .english : .chinese) : KeyResult()
        }
        shift.cancel()
        guard engine.isReady, modes.mode == .chinese else { return KeyResult() }
        // Shortcuts belong to the application; the letters typed so far are kept first.
        if input.modifiers.contains(.command) { return composing ? commitRaw() : KeyResult() }
        if !composing && !input.modifiers.isDisjoint(with: [.control, .option]) { return KeyResult() }
        guard let key = RimeKey.keysym(for: input) else { return KeyResult() }
        let handled = engine.processKey(key, mask: RimeKey.mask(for: input.modifiers))
        return collect(handled: handled)
    }

    /// Switches Chinese and English; letters being composed are inserted as typed.
    public func switchMode(to mode: InputMode) -> KeyResult {
        let result = composing && mode != modes.mode ? commitRaw() : KeyResult()
        modes.set(mode)
        return result
    }

    /// The text field is being left: keep what was typed.
    public func commitRaw() -> KeyResult {
        var result = KeyResult()
        guard composing else { return result }
        let raw = engine.rawInput
        engine.clear()
        composing = false
        result.commit = raw.isEmpty ? nil : raw
        result.changed = true
        return result
    }

    public func selectCandidate(at index: Int) -> KeyResult {
        engine.selectCandidate(at: index)
        return collect(handled: true)
    }

    public func changePage(backward: Bool) -> KeyResult {
        engine.changePage(backward: backward)
        return collect(handled: true)
    }

    private func abandon() -> KeyResult {
        var result = KeyResult()
        if composing {
            engine.clear()
            composing = false
            result.changed = true
        }
        return result
    }

    private func collect(handled: Bool) -> KeyResult {
        var result = KeyResult()
        result.handled = handled
        result.commit = engine.takeCommit()
        result.composition = engine.composition()
        result.changed = composing || result.composition != nil || result.commit != nil
        composing = result.composition != nil
        return result
    }
}
