import AppKit
import TInputKit

/// The entries of the input menu, here and in T-Agent.app's menu, and what T-Input says to that app. T-Input has no menu bar item
/// of its own: the mode is shown under the text cursor (ModeBubble).
final class InputMenu: NSObject {
    private let modes: ModeState
    private var hiding: DispatchWorkItem?
    private let bridge = AgentBridge()
    private var inUse = false
    private var publishing = false

    init(modes: ModeState) {
        self.modes = modes
    }

    /// Listens to T-Agent.app and says the state once.
    func connect() {
        bridge.onQuery = { [weak self] in self?.changed() }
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
        changed()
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
        for (node, action) in zip(choices(), [pinyin, english, voice]) {
            let item = NSMenuItem(title: node.title, action: action, keyEquivalent: "")
            item.target = target
            item.state = node.checked ? .on : .off
            if #available(macOS 14.0, *), let badge = node.badge { item.badge = NSMenuItemBadge(string: badge) }
            if node.command == AgentCommand.voice.rawValue { menu.addItem(.separator()) }
            menu.addItem(item)
        }
        return menu
    }

    private func choose(_ mode: InputMode) {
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
}
