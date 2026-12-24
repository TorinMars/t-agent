// T-Attention desktop widget: the paste of the clipboard bubble (ClipBubble.swift) into the field the person types in. See main.swift for the overview
// and the build.
import AppKit
import ApplicationServices
import Carbon

// MARK: - Pasting into the focused field
//
// The entry is on the clipboard already (T-Agent wrote it); this only finds the field with the caret (the Accessibility API) and posts Cmd+V. Cmd+V and
// not kAXSelectedTextAttribute: it carries pictures too, runs the app's own paste (its undo, its change events), and web pages often accept the
// attribute without changing anything. Both need the Accessibility permission, which watching the pointer (LinePointer.swift) does not have or need.
// macOS ties the permission to the binary's signature: a window built from changed sources has to be allowed again.

/// A field that can take the paste, as the paster found it.
protocol ClipField: AnyObject {}

/// What the bubble needs of other apps; --self-test hands in its own.
protocol ClipPaster: AnyObject {
    /// The Accessibility permission is there.
    var trusted: Bool { get }
    /// The focused field that takes text, or nil.
    func findField(_ done: @escaping (ClipField?) -> Void)
    /// Pastes the clipboard into it; true only when the field was seen to change.
    func paste(into field: ClipField, _ done: @escaping (Bool) -> Void)
    /// Puts the window in the system's list and opens System Settings there.
    func askPermission()
    /// Command+V to whatever has the keyboard (the history panel's Option+Return, as Maccy does).
    func postPaste()
}

/// What the Accessibility API says about the focused element.
struct ClipFieldFacts: Equatable {
    var role: String
    var ownWindow = false  // an element of this window itself
    var enabled = true
    var takesSelectedText = false  // kAXSelectedTextAttribute can be set
}

/// Whether it takes text: a text role (a terminal's text area cannot be set, but takes a paste), or an element whose selected text can be set (an
/// editable part of a web page). A read-only text view passes too: it ignores the paste, which is then not confirmed.
func clipEditable(_ facts: ClipFieldFacts) -> Bool {
    guard !facts.ownWindow, facts.enabled else { return false }
    return [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(facts.role) || facts.takesSelectedText
}

/// The caret and length of a field, compared before and after the paste. Nothing readable never confirms one.
struct ClipFieldMark: Equatable {
    var location: Int?
    var selected: Int?
    var characters: Int?
}

func clipPasteSeen(before: ClipFieldMark, after: ClipFieldMark) -> Bool {
    func moved(_ a: Int?, _ b: Int?) -> Bool { a != nil && b != nil && a != b }
    return moved(before.location, after.location) || moved(before.selected, after.selected) || moved(before.characters, after.characters)
}

private final class AXClipField: ClipField {
    let element: AXUIElement
    init(_ element: AXUIElement) { self.element = element }
}

/// The real one: the Accessibility API and key events. Never made offscreen (--self-test, --render-sample).
final class SystemClipPaster: ClipPaster {
    static let settingsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"

    var trusted: Bool { AXIsProcessTrusted() }

    func askPermission() {
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        if let url = URL(string: SystemClipPaster.settingsURL) { NSWorkspace.shared.open(url) }
    }

    /// Some apps (Chrome) build their accessibility tree only once they are asked, so an empty answer is asked again for a moment.
    func findField(_ done: @escaping (ClipField?) -> Void) { findField(tries: 4, done) }

    private func findField(tries: Int, _ done: @escaping (ClipField?) -> Void) {
        if let element = focusedElement(), clipEditable(facts(element)) { return done(AXClipField(element)) }
        guard tries > 1 else { return done(nil) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.findField(tries: tries - 1, done) }
    }

    private func focusedElement() -> AXUIElement? {
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.25)  // an app that hangs must not hold the window
        if let found = element(system, kAXFocusedUIElementAttribute) { return found }
        guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
        let app = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 0.25)
        _ = value(app, kAXRoleAttribute)
        return element(app, kAXFocusedUIElementAttribute)
    }

    private func facts(_ element: AXUIElement) -> ClipFieldFacts {
        AXUIElementSetMessagingTimeout(element, 0.25)
        var pid: pid_t = 0
        AXUIElementGetPid(element, &pid)
        var settable = DarwinBoolean(false)
        let known = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &settable) == .success
        return ClipFieldFacts(role: value(element, kAXRoleAttribute) as? String ?? "", ownWindow: pid == getpid(),
                              enabled: value(element, kAXEnabledAttribute) as? Bool ?? true, takesSelectedText: known && settable.boolValue)
    }

    func paste(into field: ClipField, _ done: @escaping (Bool) -> Void) {
        guard let element = (field as? AXClipField)?.element else { return done(false) }
        let before = mark(element)
        guard sendPasteKeys() else { return done(false) }
        confirm(element, before, tries: 12, done)
    }

    func postPaste() { _ = sendPasteKeys() }

    private func sendPasteKeys() -> Bool {
        let key = pasteKeyCode()
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false) else { return false }
        for event in [down, up] {
            event.flags = .maskCommand
            event.post(tap: .cgSessionEventTap)
        }
        return true
    }

    private func confirm(_ element: AXUIElement, _ before: ClipFieldMark, tries: Int, _ done: @escaping (Bool) -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            guard let self = self else { return }
            if clipPasteSeen(before: before, after: self.mark(element)) { return done(true) }
            if tries > 1 { self.confirm(element, before, tries: tries - 1, done) } else { done(false) }
        }
    }

    private func mark(_ element: AXUIElement) -> ClipFieldMark {
        var out = ClipFieldMark(characters: value(element, kAXNumberOfCharactersAttribute) as? Int)
        if let range = value(element, kAXSelectedTextRangeAttribute), CFGetTypeID(range) == AXValueGetTypeID() {
            var read = CFRange()
            if AXValueGetValue(range as! AXValue, .cfRange, &read) {
                out.location = read.location
                out.selected = read.length
            }
        }
        return out
    }

    private func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var out: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
    }

    private func element(_ from: AXUIElement, _ name: String) -> AXUIElement? {
        guard let found = value(from, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
        return (found as! AXUIElement)
    }

    /// The key that types "v" with Cmd in the current layout (another one on Dvorak); the V of a US keyboard when it cannot be read.
    private func pasteKeyCode() -> CGKeyCode {
        let fallback = CGKeyCode(kVK_ANSI_V)
        guard let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return fallback }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        return data.withUnsafeBytes { bytes -> CGKeyCode in
            guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return fallback }
            for code in [UInt16(kVK_ANSI_V)] + (0..<UInt16(50)) {
                var dead: UInt32 = 0
                var length = 0
                var text = [UniChar](repeating: 0, count: 4)
                let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), UInt32(cmdKey >> 8), UInt32(LMGetKbdType()),
                                            OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, 4, &length, &text)
                if status == noErr, length == 1, text[0] == 0x76 { return CGKeyCode(code) }
            }
            return fallback
        }
    }
}
