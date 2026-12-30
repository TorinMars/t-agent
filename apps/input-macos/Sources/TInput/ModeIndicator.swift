import AppKit
import TInputKit

/// The menu bar item "\u{4E2D} T-Input" / "A T-Input" and the input menu, shown while T-Input is in use.
final class ModeIndicator: NSObject, NSMenuDelegate {
    private let modes: ModeState
    private var item: NSStatusItem?
    private var hiding: DispatchWorkItem?

    init(modes: ModeState) {
        self.modes = modes
    }

    func show() {
        hiding?.cancel()
        if item == nil {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            item.button?.imagePosition = .imageLeading
            item.button?.title = " T-Input"
            let menu = NSMenu()
            menu.delegate = self
            item.menu = menu
            self.item = item
        }
        item?.isVisible = true
        update()
    }

    /// A moment later, so that moving between text fields does not make the item blink.
    func hideSoon() {
        hiding?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.item?.isVisible = false }
        hiding = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    func update() {
        item?.button?.image = Self.icon(modes.mode == .chinese ? "\u{4E2D}" : "A")
        item?.button?.setAccessibilityLabel(modes.mode == .chinese ? NSLocalizedString("Pinyin", comment: "")
                                                                   : NSLocalizedString("English", comment: ""))
    }

    /// A character in a rounded box, as a template image.
    static func icon(_ character: String, size: NSSize = NSSize(width: 19, height: 15)) -> NSImage {
        let image = NSImage(size: size, flipped: false) { rect in
            let box = NSBezierPath(roundedRect: rect.insetBy(dx: 0.75, dy: 0.75), xRadius: 3, yRadius: 3)
            box.lineWidth = 1.2
            NSColor.black.setStroke()
            box.stroke()
            let attributes: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: rect.height * 0.68, weight: .medium), .foregroundColor: NSColor.black,
            ]
            let text = NSAttributedString(string: character, attributes: attributes)
            let drawn = text.size()
            text.draw(at: NSPoint(x: rect.midX - drawn.width / 2, y: rect.midY - drawn.height / 2))
            return true
        }
        image.isTemplate = true
        return image
    }

    func makeMenu(target: AnyObject, pinyin: Selector, english: Selector, voice: Selector) -> NSMenu {
        let menu = NSMenu()
        fill(menu, target: target, pinyin: pinyin, english: english, voice: voice)
        return menu
    }

    private func fill(_ menu: NSMenu, target: AnyObject, pinyin: Selector, english: Selector, voice: Selector) {
        menu.removeAllItems()
        let choices: [(String, Selector, InputMode)] = [
            (NSLocalizedString("Pinyin", comment: "input menu"), pinyin, .chinese),
            (NSLocalizedString("English", comment: "input menu"), english, .english),
        ]
        for (title, action, mode) in choices {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = target
            item.state = modes.mode == mode ? .on : .off
            if #available(macOS 14.0, *) { item.badge = NSMenuItemBadge(string: "Shift") }
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let speak = NSMenuItem(title: NSLocalizedString("Voice input (hold right Option)", comment: "input menu"), action: voice, keyEquivalent: "")
        speak.target = target
        speak.state = VoiceInput.isEnabled ? .on : .off
        menu.addItem(speak)
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        fill(menu, target: self, pinyin: #selector(choosePinyin), english: #selector(chooseEnglish), voice: #selector(toggleVoice))
        AppContext.shared.words.addItems(to: menu, target: self, actions: Words.Actions(
            sync: #selector(toggleWordSync), now: #selector(syncWords), export: #selector(exportWords), load: #selector(importWords),
            devices: #selector(wordDevices), clear: #selector(clearWords), wipe: #selector(wipeWords)))
    }

    private func choose(_ mode: InputMode) {
        if let controller = AppContext.shared.active {
            controller.switchMode(to: mode)
        } else {
            modes.set(mode)
        }
    }

    @objc private func choosePinyin() { choose(.chinese) }
    @objc private func chooseEnglish() { choose(.english) }
    @objc private func toggleVoice() { VoiceInput.isEnabled.toggle() }
    @objc private func toggleWordSync() { AppContext.shared.words.toggleSync() }
    @objc private func syncWords() { AppContext.shared.words.syncNow() }
    @objc private func exportWords() { AppContext.shared.words.exportFile() }
    @objc private func importWords() { AppContext.shared.words.importFile() }
    @objc private func wordDevices() { AppContext.shared.words.removeDevice() }
    @objc private func clearWords() { AppContext.shared.words.clear() }
    @objc private func wipeWords() { AppContext.shared.words.deleteOnAgent() }
}
