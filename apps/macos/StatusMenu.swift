// T-Agent.app: the menu bar item. The entries per state (status line, which actions are enabled, the web addresses) are
// pure and covered by --self-test; the NSMenu is rebuilt from them every time it opens. See main.swift.
import AppKit

// MARK: - Menu model

enum MenuCommand: Equatable {
    case none
    case openWindow
    case openInBrowser
    case copyAddress(String)
    case openAddress(String)
    case service(ServiceAction)
    case toggleAutoStart
    case snip(SnipCommand)
    /// A command id of T-Input's menu, sent back to it.
    case input(String)
    case quit
}

struct MenuEntry: Equatable {
    var title: String
    var command: MenuCommand = .none
    var enabled: Bool = true
    var checked: Bool = false
    /// Shown instead of the entry before it while Option is held.
    var alternate: Bool = false
    var indent: Int = 0
    var separator: Bool = false
    /// The key shown beside the item.
    var key: String = ""
    var modifiers: NSEvent.ModifierFlags = []
    /// A short word at the right end (macOS 14 and newer).
    var badge: String = ""
    /// A submenu.
    var children: [MenuEntry] = []

    static let line = MenuEntry(title: "", enabled: false, separator: true)
}

func statusLine(_ state: MonitorState, config: AppConfig) -> String {
    switch state.phase {
    case .running:
        if let version = state.version ?? config.version { return "T-Agent is running (v\(version))" }
        return "T-Agent is running"
    case .notRunning: return "T-Agent is not running"
    case .checking: return "Checking T-Agent…"
    case .starting: return "Starting T-Agent…"
    case .restarting: return "Restarting T-Agent…"
    case .stopping: return "Stopping T-Agent…"
    }
}

/// Start only while it is not running; Restart and Stop only while it runs under PM2 or launchd; none while a command or a
/// start is under way. Start stays enabled without a supervisor: it explains how to start the service.
func serviceActionEnabled(_ action: ServiceAction, _ state: MonitorState, config: AppConfig) -> Bool {
    if state.commandRunning { return false }
    switch action {
    case .start: return state.phase == .notRunning
    case .restart, .stop: return state.phase == .running && config.supervisor.controllable
    }
}

/// The menu bar menu: the status (and that browsers use the same service), Open T-Agent, Open in Browser, the web
/// addresses (a click copies one, Option-click opens it in the browser), Start / Restart / Stop, the launch preference
/// and Quit.
/// `input` is the T-Input group, empty while T-Input is not in use (InputLink.swift); `screenshot` the Screenshot group
/// (SnipController.swift).
func statusMenuEntries(_ state: MonitorState, config: AppConfig, autoStart: Bool, screenshot: [MenuEntry] = [],
                       input: [MenuEntry] = []) -> [MenuEntry] {
    var entries: [MenuEntry] = [
        MenuEntry(title: statusLine(state, config: config), enabled: false),
        MenuEntry(title: "The same web service your browsers use", enabled: false),
        .line,
    ]
    if !input.isEmpty {
        entries.append(contentsOf: input)
        entries.append(.line)
    }
    entries += [
        MenuEntry(title: "Open T-Agent", command: .openWindow),
        MenuEntry(title: "Open in Browser", command: .openInBrowser, enabled: state.phase == .running),
        .line,
        MenuEntry(title: "Web addresses", enabled: false),
    ]
    for address in config.addresses {
        entries.append(MenuEntry(title: "\(address.label): \(address.url)", command: .copyAddress(address.url), indent: 1))
        entries.append(MenuEntry(title: "Open \(address.label) in Browser: \(address.url)", command: .openAddress(address.url),
                                 alternate: true, indent: 1))
    }
    entries.append(MenuEntry(title: "Click an address to copy it; hold Option to open it.", enabled: false, indent: 1))
    entries.append(.line)
    for action in [ServiceAction.start, .restart, .stop] {
        entries.append(MenuEntry(title: action.title, command: .service(action), enabled: serviceActionEnabled(action, state, config: config)))
    }
    entries.append(.line)
    if !screenshot.isEmpty {
        entries.append(contentsOf: screenshot)
        entries.append(.line)
    }
    entries.append(MenuEntry(title: "Start T-Agent when the app opens", command: .toggleAutoStart, checked: autoStart))
    entries.append(.line)
    entries.append(MenuEntry(title: "Quit T-Agent app", command: .quit))
    return entries
}

// MARK: - NSMenu

/// Carries a MenuCommand on an NSMenuItem.
final class MenuCommandBox: NSObject {
    let command: MenuCommand
    init(_ command: MenuCommand) { self.command = command }
}

/// NSMenu items for the entries; every item with a command calls `action` on `target` with the item as the sender.
func buildMenuItems(_ entries: [MenuEntry], target: AnyObject?, action: Selector) -> [NSMenuItem] {
    entries.map { entry in
        if entry.separator { return NSMenuItem.separator() }
        let item = NSMenuItem(title: entry.title, action: entry.command == .none ? nil : action, keyEquivalent: "")
        item.target = entry.command == .none ? nil : target
        item.isEnabled = entry.enabled
        item.state = entry.checked ? .on : .off
        item.indentationLevel = entry.indent
        item.representedObject = MenuCommandBox(entry.command)
        if !entry.key.isEmpty {
            item.keyEquivalent = entry.key
            item.keyEquivalentModifierMask = entry.modifiers
            // The character already comes from the person's keyboard layout.
            item.allowsAutomaticKeyEquivalentLocalization = false
        }
        if #available(macOS 14.0, *), !entry.badge.isEmpty { item.badge = NSMenuItemBadge(string: entry.badge) }
        if !entry.children.isEmpty {
            let menu = NSMenu(title: entry.title)
            menu.autoenablesItems = false
            buildMenuItems(entry.children, target: target, action: action).forEach { menu.addItem($0) }
            item.submenu = menu
        }
        if entry.alternate {
            item.isAlternate = true
            item.keyEquivalentModifierMask = [.option]
        }
        return item
    }
}

/// What the menu bar icon shows: the app, or the mode of T-Input while that is the selected input source.
enum MenuBarMark: Equatable {
    case app, chinese, english
}

/// The menu bar icon, drawn in code as a template image: a rounded square with a T, or the mode mark (StatusMark.swift).
func statusItemImage(_ mark: MenuBarMark = .app) -> NSImage {
    let image: NSImage
    switch mark {
    case .app:
        image = framedStatusImage {
            let letter = NSBezierPath()
            letter.lineWidth = 1.5
            letter.lineCapStyle = .round
            letter.move(to: NSPoint(x: 6, y: 12))
            letter.line(to: NSPoint(x: 12, y: 12))
            letter.move(to: NSPoint(x: 9, y: 12))
            letter.line(to: NSPoint(x: 9, y: 5.5))
            letter.stroke()
        }
    case .chinese: image = modeStatusImage(chinese: true)
    case .english: image = modeStatusImage(chinese: false)
    }
    image.accessibilityDescription = statusLabel(mark)
    return image
}

/// The accessibility label of the icon: the mode in words.
func statusLabel(_ mark: MenuBarMark) -> String {
    switch mark {
    case .app: return "T-Agent"
    case .chinese: return "T-Agent, T-Input Chinese"
    case .english: return "T-Agent, T-Input English"
    }
}

/// The tooltip: the service's status, and the mode in words while T-Input is selected. `switches`: a click changes the mode.
func statusToolTip(_ status: String, mark: MenuBarMark, switches: Bool = false) -> String {
    let hint = switches ? "\nClick to switch, right-click for the menu" : ""
    switch mark {
    case .app: return status
    case .chinese: return status + "\nT-Input: Chinese" + hint
    case .english: return status + "\nT-Input: English" + hint
    }
}

/// What a click on the icon sends: `toggle`, the command that changes T-Input's mode (nil while there is nothing to switch),
/// for a plain left click. Nil opens the menu: a right, Control- or Option-click, and a press that is no mouse click
/// (accessibility).
func statusClickCommand(_ type: NSEvent.EventType?, modifiers: NSEvent.ModifierFlags, toggle: String?) -> String? {
    guard type == .leftMouseDown, modifiers.isDisjoint(with: [.control, .option, .command]) else { return nil }
    return toggle
}

/// The NSStatusItem. It has no menu of its own, so that a click reaches `clicked`; the menu is attached only while it is
/// open, and rebuilt from `entries()` each time.
final class StatusMenuController: NSObject, NSMenuDelegate {
    let item: NSStatusItem
    let menu = NSMenu()
    var entries: () -> [MenuEntry]
    var perform: (MenuCommand) -> Void
    /// Asked at every click: the command that changes T-Input's mode, nil while a click opens the menu.
    var toggle: () -> String?

    init(entries: @escaping () -> [MenuEntry], perform: @escaping (MenuCommand) -> Void,
         toggle: @escaping () -> String? = { nil }) {
        self.entries = entries
        self.perform = perform
        self.toggle = toggle
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()
        item.button?.image = statusItemImage()
        item.button?.toolTip = "T-Agent"
        menu.autoenablesItems = false
        menu.delegate = self
        item.button?.target = self
        item.button?.action = #selector(clicked(_:))
        item.button?.sendAction(on: [.leftMouseDown, .rightMouseDown])
    }

    @objc func clicked(_ sender: Any?) {
        let event = NSApp.currentEvent
        if let command = statusClickCommand(event?.type, modifiers: event?.modifierFlags ?? [], toggle: toggle()) {
            perform(.input(command))
            return
        }
        // With a menu attached, the press opens it as a menu bar menu (highlight and position); it returns once closed.
        item.menu = menu
        item.button?.performClick(nil)
        item.menu = nil
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        for entry in buildMenuItems(entries(), target: self, action: #selector(choose(_:))) { menu.addItem(entry) }
    }

    /// The icon alone, always of the same size: never any text beside it.
    func show(_ mark: MenuBarMark, status: String) {
        item.button?.image = statusItemImage(mark)
        item.button?.toolTip = statusToolTip(status, mark: mark, switches: toggle() != nil)
        item.button?.setAccessibilityLabel(statusLabel(mark))
    }

    @objc func choose(_ sender: NSMenuItem) {
        guard let box = sender.representedObject as? MenuCommandBox else { return }
        perform(box.command)
    }
}
