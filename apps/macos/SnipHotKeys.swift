// T-Agent.app: the shortcuts of the screenshot tools: the presets of the global hot keys (Carbon RegisterEventHotKey, which needs
// no Accessibility permission), the rule that leaves F1 / F3 to Snipaste, and what a key does in the capture overlay. The decisions
// are pure and covered by --self-test; the registrar that calls Carbon is never run there. See main.swift.
import AppKit
import Carbon

// MARK: - Presets

enum SnipHotKeyAction: UInt32, CaseIterable {
    case capture = 1, pin = 2, togglePins = 3
}

struct SnipHotKey: Equatable {
    var action: SnipHotKeyAction
    var keyCode: UInt32
    var modifiers: NSEvent.ModifierFlags
    var label: String
    /// The character NSMenuItem shows for the key.
    var menuKey: String
}

enum SnipPreset: String, CaseIterable {
    /// `standard` is the default set.
    case standard, function, controlCommand, optionCommand

    var title: String {
        switch self {
        case .standard: return "Option+A / F3"
        case .function: return "F1 / F3"
        case .controlCommand: return "Ctrl+Cmd+A / Ctrl+Cmd+P"
        case .optionCommand: return "Option+Cmd+1 / Option+Cmd+2"
        }
    }

    /// Capture, pin, and hide or show the pins (the pin key with Shift).
    var keys: [SnipHotKey] {
        func functionKey(_ code: Int) -> String { String(Character(UnicodeScalar(code)!)) }
        switch self {
        case .standard:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_A), modifiers: [.option], label: "Option+A", menuKey: "a"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_F3), modifiers: [], label: "F3", menuKey: functionKey(NSF3FunctionKey)),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_F3), modifiers: [.shift], label: "Shift+F3", menuKey: functionKey(NSF3FunctionKey))]
        case .function:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_F1), modifiers: [], label: "F1", menuKey: functionKey(NSF1FunctionKey)),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_F3), modifiers: [], label: "F3", menuKey: functionKey(NSF3FunctionKey)),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_F3), modifiers: [.shift], label: "Shift+F3", menuKey: functionKey(NSF3FunctionKey))]
        case .controlCommand:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_A), modifiers: [.control, .command], label: "Ctrl+Cmd+A", menuKey: "a"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_ANSI_P), modifiers: [.control, .command], label: "Ctrl+Cmd+P", menuKey: "p"),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_ANSI_P), modifiers: [.control, .command, .shift], label: "Shift+Ctrl+Cmd+P", menuKey: "p")]
        case .optionCommand:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_1), modifiers: [.option, .command], label: "Option+Cmd+1", menuKey: "1"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_ANSI_2), modifiers: [.option, .command], label: "Option+Cmd+2", menuKey: "2"),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_ANSI_2), modifiers: [.option, .command, .shift], label: "Shift+Option+Cmd+2", menuKey: "2")]
        }
    }
}

/// Whether a running app is Snipaste (its bundle id contains "snipaste" in any case).
func snipasteRunning(_ bundleIds: [String]) -> Bool {
    bundleIds.contains { $0.lowercased().contains("snipaste") }
}

/// Whether Snipaste takes this key: F1 or F3 alone or with Shift.
func snipSnipasteHolds(_ key: SnipHotKey) -> Bool {
    (key.keyCode == UInt32(kVK_F1) || key.keyCode == UInt32(kVK_F3)) && key.modifiers.subtracting(.shift).isEmpty
}

/// The hot keys to register: none while the tools are off, and no F1 / F3 while Snipaste runs.
func snipHotKeysToRegister(_ keys: [SnipHotKey], toolsOn: Bool, snipaste: Bool) -> [SnipHotKey] {
    if !toolsOn { return [] }
    return snipaste ? keys.filter { !snipSnipasteHolds($0) } : keys
}

func snipHotKeysToRegister(preset: SnipPreset, toolsOn: Bool, snipaste: Bool) -> [SnipHotKey] {
    snipHotKeysToRegister(preset.keys, toolsOn: toolsOn, snipaste: snipaste)
}

func snipCarbonModifiers(_ flags: NSEvent.ModifierFlags) -> UInt32 {
    var value = 0
    if flags.contains(.command) { value |= cmdKey }
    if flags.contains(.shift) { value |= shiftKey }
    if flags.contains(.option) { value |= optionKey }
    if flags.contains(.control) { value |= controlKey }
    return UInt32(value)
}

// MARK: - The real registrar

private let snipHotKeySignature: OSType = 0x54_41_53_4E // "TASN"

/// Carbon hot keys. `onPress` is called on the main thread.
final class SnipHotKeyCenter {
    var onPress: (SnipHotKeyAction) -> Void = { _ in }
    private var registered: [EventHotKeyRef] = []
    private var handler: EventHandlerRef?

    private func installHandler() {
        if handler != nil { return }
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, context in
            var id = EventHotKeyID()
            let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                                           MemoryLayout<EventHotKeyID>.size, nil, &id)
            guard status == noErr, id.signature == snipHotKeySignature, let context = context,
                  let action = SnipHotKeyAction(rawValue: id.id) else { return OSStatus(eventNotHandledErr) }
            Unmanaged<SnipHotKeyCenter>.fromOpaque(context).takeUnretainedValue().onPress(action)
            return noErr
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
    }

    /// False when the key cannot be registered (another app holds it).
    func register(_ key: SnipHotKey) -> Bool {
        installHandler()
        var reference: EventHotKeyRef?
        let id = EventHotKeyID(signature: snipHotKeySignature, id: key.action.rawValue)
        let status = RegisterEventHotKey(key.keyCode, snipCarbonModifiers(key.modifiers), id, GetApplicationEventTarget(),
                                         OptionBits(kEventHotKeyExclusive), &reference)
        guard status == noErr, let made = reference else { return false }
        registered.append(made)
        return true
    }

    func unregisterAll() {
        registered.forEach { UnregisterEventHotKey($0) }
        registered = []
    }
}

// MARK: - Keys of the overlay

enum SnipKey: Equatable {
    case cancel, copy, save, pin, recognise, undo, redo, copyColor
    case nudge(CGFloat, CGFloat)
}

/// What a key does in the capture overlay. `characters` is charactersIgnoringModifiers; `pin` is the pin shortcut in effect.
func snipKey(keyCode: UInt16, characters: String, flags: NSEvent.ModifierFlags,
             pin: SnipShortcut? = SnipShortcut(keyCode: UInt32(kVK_F3))) -> SnipKey? {
    if SnipShortcut(keyCode: UInt32(keyCode), modifiers: flags) == pin { return .pin }
    let command = flags.contains(.command)
    let shift = flags.contains(.shift)
    let other = flags.contains(.control) || flags.contains(.option)
    if other { return nil }
    let letter = characters.lowercased()
    if command {
        switch letter {
        case "s": return .save
        case "c": return .copy
        case "z": return shift ? .redo : .undo
        default: return nil
        }
    }
    let step: CGFloat = shift ? 10 : 1
    switch Int(keyCode) {
    case kVK_Escape: return .cancel
    case kVK_Return, kVK_ANSI_KeypadEnter: return .copy
    case kVK_LeftArrow: return .nudge(-step, 0)
    case kVK_RightArrow: return .nudge(step, 0)
    case kVK_UpArrow: return .nudge(0, -step)
    case kVK_DownArrow: return .nudge(0, step)
    default: break
    }
    switch letter {
    case "p": return .pin
    case "t": return .recognise
    case "c": return .copyColor
    default: return nil
    }
}
