import AppKit
import TInputKit

/// The entries of the input menu, what T-Input says to T-Agent.app, and T-Input's own menu bar item: the mode mark, shown while
/// T-Input is the selected input source and no T-Agent.app shows it in its item (AgentBridge).
final class InputMenu: NSObject, NSMenuDelegate {
    private let modes: ModeState
    private var item: NSStatusItem?
    /// The own item's menu, attached to it only while it is open.
    private let itemMenu = NSMenu()
    /// A running app has had its chance to answer.
    private var settled = false
    private var hiding: DispatchWorkItem?
    private let bridge = AgentBridge()
    private var inUse = false
    private var publishing = false

    init(modes: ModeState) {
        self.modes = modes
    }

    /// Listens to T-Agent.app and says the state once. The own item waits a moment, so that a running app has answered first.
    func connect() {
        bridge.onQuery = { [weak self] in self?.changed() }
        bridge.onItemChange = { [weak self] in self?.refreshItem() }
        bridge.onSelectionChange = { selected in if !selected { AppContext.shared.modeLabel.deselected() } }
        bridge.onCommand = { [weak self] command in
            // Not from inside the notification: a command may open a dialog that waits.
            RunLoop.main.perform(inModes: [.default]) {
                if NSApp.modalWindow == nil { self?.perform(command) }
            }
        }
        bridge.start()
        AppContext.shared.words.onChange = { [weak self] in self?.changed() }
        changed()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            self?.settled = true
            self?.refreshItem()
        }
    }

    func show() {
        hiding?.cancel()
        inUse = true
        // In case a change of the input source was not heard.
        bridge.readSelection()
        update()
    }

    func update() {
        refreshItem()
        changed()
    }

    /// Always the same size and never any text beside it.
    private func refreshItem() {
        guard settled, bridge.merge.ownItemVisible else {
            item?.isVisible = false
            return
        }
        if item == nil {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            itemMenu.delegate = self
            item.button?.target = self
            item.button?.action = #selector(itemClicked)
            item.button?.sendAction(on: [.leftMouseDown, .rightMouseDown])
            self.item = item
        }
        let words = "T-Input: \(modeName)"
        item?.isVisible = true
        item?.button?.image = modeStatusImage(chinese: modes.mode == .chinese)
        item?.button?.toolTip = words + "\n" + NSLocalizedString("Click to switch, right-click for the menu", comment: "menu bar tooltip")
        item?.button?.setAccessibilityLabel(words)
    }

    /// A moment later, so that moving between text fields does not make the app's menu section blink.
    func hideSoon() {
        hiding?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.inUse = false
            self?.changed()
        }
        hiding = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    /// Tells T-Agent.app the state; several changes in one turn are said once.
    func changed() {
        if publishing { return }
        publishing = true
        RunLoop.main.perform(inModes: [.common]) { [weak self] in
            guard let self else { return }
            self.publishing = false
            self.bridge.publish(inUse: self.inUse, mode: self.modeName, menu: self.agentMenu())
        }
    }

    private var modeName: String {
        modes.mode == .chinese ? NSLocalizedString("Pinyin", comment: "") : NSLocalizedString("English", comment: "")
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

    /// A character in a rounded box, as a template image: the icon of the input source (BuildTools).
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
        fill(menu, target: self, pinyin: #selector(choosePinyin), english: #selector(chooseEnglish), voice: #selector(toggleVoiceItem))
        AppContext.shared.words.addItems(to: menu, target: self, actions: Words.Actions(
            sync: #selector(toggleWordSync), now: #selector(syncWords), export: #selector(exportWords), load: #selector(importWords),
            devices: #selector(wordDevices), clear: #selector(clearWords), wipe: #selector(wipeWords)))
        if AppContext.shared.update.waiting {
            menu.addItem(.separator())
            let item = NSMenuItem(title: SelfUpdate.menuTitle, action: #selector(restartForUpdate), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
    }

    @objc private func itemClicked() {
        let event = NSApp.currentEvent
        let flags = event?.modifierFlags ?? []
        if ItemClick.switchesMode(leftButton: event?.type == .leftMouseDown, control: flags.contains(.control),
                                  option: flags.contains(.option), command: flags.contains(.command)) {
            choose(modes.mode == .chinese ? .english : .chinese)
            return
        }
        // With a menu attached, the press opens it as a menu bar menu; it returns once closed.
        item?.menu = itemMenu
        item?.button?.performClick(nil)
        item?.menu = nil
    }

    private func choose(_ mode: InputMode) {
        // Kept by the next field when none is active now.
        AppContext.shared.fields.chosen()
        if let controller = AppContext.shared.active {
            controller.switchMode(to: mode)
        } else {
            modes.set(mode)
        }
    }

    private func toggleVoice() {
        VoiceInput.isEnabled.toggle()
        changed()
    }

    @objc private func restartForUpdate() { AppContext.shared.update.restartOnRequest() }
    @objc private func choosePinyin() { choose(.chinese) }
    @objc private func chooseEnglish() { choose(.english) }
    @objc private func toggleVoiceItem() { toggleVoice() }
    @objc private func toggleWordSync() { AppContext.shared.words.toggleSync() }
    @objc private func syncWords() { AppContext.shared.words.syncNow() }
    @objc private func exportWords() { AppContext.shared.words.exportFile() }
    @objc private func importWords() { AppContext.shared.words.importFile() }
    @objc private func wordDevices() { AppContext.shared.words.removeDevice() }
    @objc private func clearWords() { AppContext.shared.words.clear() }
    @objc private func wipeWords() { AppContext.shared.words.deleteOnAgent() }
}
