import AppKit
import TInputKit

/// The menu bar item "\u{4E2D} T-Input" / "A T-Input" and the input menu, shown while T-Input is in use. While T-Agent.app
/// shows both as one item of its own (AgentBridge), this item stays hidden.
final class ModeIndicator: NSObject, NSMenuDelegate {
    private let modes: ModeState
    private var item: NSStatusItem?
    private var hiding: DispatchWorkItem?
    private let bridge = AgentBridge()
    private var inUse = false
    private var publishing = false

    init(modes: ModeState) {
        self.modes = modes
    }

    /// Listens to T-Agent.app and says the state once, so that a running app has answered before the item is first needed.
    func connect() {
        bridge.onQuery = { [weak self] in self?.changed() }
        bridge.onMergeChange = { [weak self] in self?.refreshItem() }
        bridge.onCommand = { [weak self] command in
            // Not from inside the notification: a command may open a dialog that waits.
            RunLoop.main.perform(inModes: [.default]) {
                if NSApp.modalWindow == nil { self?.perform(command) }
            }
        }
        bridge.start()
        AppContext.shared.words.onChange = { [weak self] in self?.changed() }
        changed()
    }

    func show() {
        hiding?.cancel()
        inUse = true
        update()
    }

    /// A moment later, so that moving between text fields does not make the item blink.
    func hideSoon() {
        hiding?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.inUse = false
            self?.update()
        }
        hiding = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    func update() {
        refreshItem()
        changed()
    }

    /// Tells T-Agent.app the state; several changes in one turn are said once.
    func changed() {
        if publishing { return }
        publishing = true
        RunLoop.main.perform(inModes: [.common]) { [weak self] in
            guard let self else { return }
            self.publishing = false
            self.bridge.publish(inUse: self.inUse, label: self.label, mode: self.modeName, menu: self.agentMenu())
        }
    }

    private var label: String { modes.mode == .chinese ? "\u{4E2D}" : "A" }

    private var modeName: String {
        modes.mode == .chinese ? NSLocalizedString("Pinyin", comment: "") : NSLocalizedString("English", comment: "")
    }

    private func refreshItem() {
        bridge.use(inUse)
        guard bridge.merge.ownItemVisible else {
            item?.isVisible = false
            return
        }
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
        item?.button?.image = Self.icon(label)
        item?.button?.setAccessibilityLabel(modeName)
    }

    /// The mode and voice entries, the same for every menu that shows them.
    private func choices() -> [MenuNode] {
        [MenuNode(NSLocalizedString("Pinyin", comment: "input menu"), .pinyin, checked: modes.mode == .chinese, badge: "Shift"),
         MenuNode(NSLocalizedString("English", comment: "input menu"), .english, checked: modes.mode == .english, badge: "Shift"),
         MenuNode(NSLocalizedString("Voice input (hold right Option)", comment: "input menu"), .voice, checked: VoiceInput.isEnabled)]
    }

    private func agentMenu() -> [MenuNode] {
        choices() + [MenuNode(NSLocalizedString("Words", comment: "input menu"), children: AppContext.shared.words.entries())]
    }

    private func perform(_ command: AgentCommand) {
        let words = AppContext.shared.words
        switch command {
        case .pinyin: choose(.chinese)
        case .english: choose(.english)
        case .voice: toggleVoice()
        case .wordSync: words.toggleSync()
        case .syncNow: words.syncNow()
        case .exportWords: words.exportFile()
        case .importWords: words.importFile()
        case .wordDevices: words.removeDevice()
        case .clearWords: words.clear()
        case .wipeWords: words.deleteOnAgent()
        }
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
        for (node, action) in zip(choices(), [pinyin, english, voice]) {
            let item = NSMenuItem(title: node.title, action: action, keyEquivalent: "")
            item.target = target
            item.state = node.checked ? .on : .off
            if #available(macOS 14.0, *), let badge = node.badge { item.badge = NSMenuItemBadge(string: badge) }
            if node.command == AgentCommand.voice.rawValue { menu.addItem(.separator()) }
            menu.addItem(item)
        }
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
    @objc private func toggleVoice() {
        VoiceInput.isEnabled.toggle()
        changed()
    }
    @objc private func toggleWordSync() { AppContext.shared.words.toggleSync() }
    @objc private func syncWords() { AppContext.shared.words.syncNow() }
    @objc private func exportWords() { AppContext.shared.words.exportFile() }
    @objc private func importWords() { AppContext.shared.words.importFile() }
    @objc private func wordDevices() { AppContext.shared.words.removeDevice() }
    @objc private func clearWords() { AppContext.shared.words.clear() }
    @objc private func wipeWords() { AppContext.shared.words.deleteOnAgent() }
}
