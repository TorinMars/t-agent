// T-Agent.app: the shortcuts the person records themselves ("Custom…" in the Shortcuts menu): which keys are accepted, their
// names in the person's keyboard layout (the lookup is injected), the saved text and what a key press does while recording.
// Everything here is pure and covered by --self-test; the window is SnipShortcutView.swift. See main.swift.
import AppKit
import Carbon

// MARK: - A shortcut

/// The modifiers that take part in a shortcut; fn, Caps Lock and the keypad flag do not.
let snipShortcutModifiers: NSEvent.ModifierFlags = [.command, .control, .option, .shift]

struct SnipShortcut: Equatable {
    var keyCode: UInt32
    var modifiers: NSEvent.ModifierFlags

    init(keyCode: UInt32, modifiers: NSEvent.ModifierFlags = []) {
        self.keyCode = keyCode
        self.modifiers = modifiers.intersection(snipShortcutModifiers)
    }
}

/// The shortcut of each action; an action without one is not in it.
typealias SnipShortcuts = [SnipHotKeyAction: SnipShortcut]

func snipShortcuts(_ preset: SnipPreset) -> SnipShortcuts {
    var made: SnipShortcuts = [:]
    for key in preset.keys { made[key.action] = SnipShortcut(keyCode: key.keyCode, modifiers: key.modifiers) }
    return made
}

extension SnipHotKeyAction {
    var title: String {
        switch self {
        case .capture: return "Capture"
        case .pin: return "Pin"
        case .togglePins: return "Hide or Show Pins"
        }
    }
}

/// The menu title of a preset, its letters and digits named by the keyboard layout: "Option+A / F3".
func snipPresetTitle(_ preset: SnipPreset, character: (UInt32) -> String?) -> String {
    snipHotKeys(snipShortcuts(preset), character: character).filter { $0.action != .togglePins }.map { $0.label }.joined(separator: " / ")
}

// MARK: - Which keys

/// F1 to F19, in order.
let snipFunctionKeyCodes: [Int] = [kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10,
                                   kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19]

private let snipModifierKeyCodes: [Int] = [kVK_Command, kVK_RightCommand, kVK_Shift, kVK_RightShift, kVK_Option, kVK_RightOption,
                                           kVK_Control, kVK_RightControl, kVK_CapsLock, kVK_Function]

/// Why a combination cannot be a global shortcut, or nil: F1–F19 alone or with modifiers, any other key with Command,
/// Control or Option.
func snipShortcutProblem(_ shortcut: SnipShortcut) -> String? {
    let code = Int(shortcut.keyCode)
    if code >= 128 || snipModifierKeyCodes.contains(code) { return "This key cannot be used." }
    if snipFunctionKeyCodes.contains(code) { return nil }
    if shortcut.modifiers.isDisjoint(with: [.command, .control, .option]) { return "Add Command, Control or Option to this key." }
    return nil
}

/// The action that already has this combination, other than `action`.
func snipShortcutHolder(_ shortcut: SnipShortcut, in keys: SnipShortcuts, except action: SnipHotKeyAction) -> SnipHotKeyAction? {
    SnipHotKeyAction.allCases.first { $0 != action && keys[$0] == shortcut }
}

enum SnipRecordStep: Equatable {
    case cancel
    case refuse(String)
    case accept(SnipShortcut)
}

/// What a key press does while the row of `action` records. Esc without Command, Control or Option cancels.
func snipRecordStep(keyCode: UInt16, flags: NSEvent.ModifierFlags, action: SnipHotKeyAction, keys: SnipShortcuts,
                    character: (UInt32) -> String?) -> SnipRecordStep {
    let shortcut = SnipShortcut(keyCode: UInt32(keyCode), modifiers: flags)
    if Int(keyCode) == kVK_Escape && shortcut.modifiers.isDisjoint(with: [.command, .control, .option]) { return .cancel }
    if let problem = snipShortcutProblem(shortcut) { return .refuse(problem) }
    if snipKeyName(shortcut.keyCode, character: character) == nil { return .refuse("This key cannot be used.") }
    if let holder = snipShortcutHolder(shortcut, in: keys, except: action) { return .refuse("Already used for \(holder.title).") }
    return .accept(shortcut)
}

// MARK: - Names

/// The name of a key and the character NSMenuItem shows for it. `character` asks the person's keyboard layout what a letter,
/// digit or symbol key types; nil when the key has no name.
func snipKeyName(_ keyCode: UInt32, character: (UInt32) -> String?) -> (label: String, menuKey: String)? {
    func symbol(_ value: Int) -> String { String(Character(UnicodeScalar(value)!)) }
    let code = Int(keyCode)
    if let index = snipFunctionKeyCodes.firstIndex(of: code) { return ("F\(index + 1)", symbol(NSF1FunctionKey + index)) }
    let named: [Int: (String, String)] = [
        kVK_Space: ("Space", " "), kVK_Return: ("Return", "\r"), kVK_Tab: ("Tab", "\t"), kVK_Delete: ("Delete", "\u{8}"),
        kVK_ForwardDelete: ("Forward Delete", symbol(NSDeleteFunctionKey)), kVK_Escape: ("Esc", "\u{1b}"),
        kVK_LeftArrow: ("Left Arrow", symbol(NSLeftArrowFunctionKey)), kVK_RightArrow: ("Right Arrow", symbol(NSRightArrowFunctionKey)),
        kVK_UpArrow: ("Up Arrow", symbol(NSUpArrowFunctionKey)), kVK_DownArrow: ("Down Arrow", symbol(NSDownArrowFunctionKey)),
        kVK_Home: ("Home", symbol(NSHomeFunctionKey)), kVK_End: ("End", symbol(NSEndFunctionKey)),
        kVK_PageUp: ("Page Up", symbol(NSPageUpFunctionKey)), kVK_PageDown: ("Page Down", symbol(NSPageDownFunctionKey)),
        kVK_ANSI_KeypadEnter: ("Keypad Enter", "\u{3}"), kVK_ANSI_KeypadClear: ("Keypad Clear", symbol(NSClearLineFunctionKey))]
    if let name = named[code] { return name }
    guard let typed = character(keyCode), typed.count == 1,
          !typed.unicodeScalars.contains(where: { $0.properties.generalCategory == .control || $0.properties.isWhitespace }) else { return nil }
    let upper = typed.uppercased()
    let label = upper.count == 1 ? upper : typed
    let keypad = [kVK_ANSI_Keypad0, kVK_ANSI_Keypad1, kVK_ANSI_Keypad2, kVK_ANSI_Keypad3, kVK_ANSI_Keypad4, kVK_ANSI_Keypad5,
                  kVK_ANSI_Keypad6, kVK_ANSI_Keypad7, kVK_ANSI_Keypad8, kVK_ANSI_Keypad9, kVK_ANSI_KeypadDecimal,
                  kVK_ANSI_KeypadMultiply, kVK_ANSI_KeypadPlus, kVK_ANSI_KeypadDivide, kVK_ANSI_KeypadMinus, kVK_ANSI_KeypadEquals]
    return (keypad.contains(code) ? "Keypad \(label)" : label, typed.lowercased())
}

/// The hot key of a shortcut: "Shift+Ctrl+Option+Cmd+X", the order of the presets' labels.
func snipHotKey(_ action: SnipHotKeyAction, _ shortcut: SnipShortcut, character: (UInt32) -> String?) -> SnipHotKey {
    let name = snipKeyName(shortcut.keyCode, character: character) ?? (label: "Key \(shortcut.keyCode)", menuKey: "")
    let prefixes: [(NSEvent.ModifierFlags, String)] = [(.shift, "Shift+"), (.control, "Ctrl+"), (.option, "Option+"), (.command, "Cmd+")]
    let prefix = prefixes.filter { shortcut.modifiers.contains($0.0) }.map { $0.1 }.joined()
    return SnipHotKey(action: action, keyCode: shortcut.keyCode, modifiers: shortcut.modifiers, label: prefix + name.label, menuKey: name.menuKey)
}

func snipHotKeys(_ keys: SnipShortcuts, character: (UInt32) -> String?) -> [SnipHotKey] {
    SnipHotKeyAction.allCases.compactMap { action in keys[action].map { snipHotKey(action, $0, character: character) } }
}

// MARK: - Saved

private let snipActionNames: [(SnipHotKeyAction, String)] = [(.capture, "capture"), (.pin, "pin"), (.togglePins, "togglePins")]

/// The text kept in the app's defaults: {"capture":{"key":122,"modifiers":0}}, the modifiers as Carbon's mask.
func snipEncodeShortcuts(_ keys: SnipShortcuts) -> String {
    var object: [String: [String: Int]] = [:]
    for (action, name) in snipActionNames {
        if let shortcut = keys[action] { object[name] = ["key": Int(shortcut.keyCode), "modifiers": Int(snipCarbonModifiers(shortcut.modifiers))] }
    }
    let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
    return String(decoding: data, as: UTF8.self)
}

/// Nil when the text is missing, unreadable or holds a combination the window would not accept.
func snipDecodeShortcuts(_ text: String?) -> SnipShortcuts? {
    guard let text = text, let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
          object.keys.allSatisfy({ key in snipActionNames.contains { $0.1 == key } }) else { return nil }
    let masks: [(Int, NSEvent.ModifierFlags)] = [(cmdKey, .command), (shiftKey, .shift), (optionKey, .option), (controlKey, .control)]
    var keys: SnipShortcuts = [:]
    for (action, name) in snipActionNames {
        guard let value = object[name] else { continue }
        guard let entry = value as? [String: Int], let code = entry["key"], let mask = entry["modifiers"],
              (0..<128).contains(code), mask & ~(cmdKey | shiftKey | optionKey | controlKey) == 0 else { return nil }
        let flags = masks.filter { mask & $0.0 != 0 }.reduce(into: NSEvent.ModifierFlags()) { $0.insert($1.1) }
        let shortcut = SnipShortcut(keyCode: UInt32(code), modifiers: flags)
        if snipShortcutProblem(shortcut) != nil || snipShortcutHolder(shortcut, in: keys, except: action) != nil { return nil }
        keys[action] = shortcut
    }
    return keys
}
