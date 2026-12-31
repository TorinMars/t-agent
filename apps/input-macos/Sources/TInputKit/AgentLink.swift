import Foundation

/// What T-Input and T-Agent.app say to each other on this Mac, so that the app's menu bar menu can show the input
/// menu and switch its icon to the mode ("One menu bar item with T-Agent.app" in docs/design/input.md). Only the mode, the menu entries and command ids
/// cross; never typed text, candidates or words. apps/macos/InputLink.swift holds the same names (test/input-app.test.js).
public enum AgentLink {
    /// T-Input to the app: its state, as JSON under `jsonKey`.
    public static let stateName = "local.t-agent.input.state"
    /// The app to T-Input: say your state.
    public static let queryName = "local.t-agent.input.query"
    /// The app to T-Input: "I show the merged item", with its process id under `pidKey`.
    public static let shownName = "local.t-agent.input.shown"
    /// The app to T-Input: one chosen menu entry, its id under `commandKey`.
    public static let commandName = "local.t-agent.input.command"
    public static let jsonKey = "json"
    public static let pidKey = "pid"
    public static let commandKey = "command"
    /// The only app whose answer hides T-Input's own item.
    public static let appBundleID = "local.t-agent.app"
}

/// The only commands T-Input takes from the app.
public enum AgentCommand: String, CaseIterable {
    case pinyin = "mode.pinyin"
    case english = "mode.english"
    case voice = "voice.toggle"
    case wordSync = "words.sync"
    case syncNow = "words.syncNow"
    case exportWords = "words.export"
    case importWords = "words.import"
    case wordDevices = "words.devices"
    case clearWords = "words.clear"
    case wipeWords = "words.wipe"
}

/// One menu entry, its title already in the person's language.
public struct MenuNode: Codable, Equatable {
    public var title: String
    public var command: String?
    public var enabled: Bool
    public var checked: Bool
    public var badge: String?
    public var children: [MenuNode]?

    public init(_ title: String, _ command: AgentCommand? = nil, enabled: Bool = true, checked: Bool = false, badge: String? = nil,
                children: [MenuNode]? = nil) {
        self.title = title
        self.command = command?.rawValue
        self.enabled = enabled
        self.checked = checked
        self.badge = badge
        self.children = children
    }
}

public struct AgentState: Codable, Equatable {
    public var pid: Int32
    /// T-Input is the input method in use.
    public var inUse: Bool
    /// Always empty: an older T-Agent.app shows it beside its icon, and needs the field to read the state.
    public var label = ""
    /// The mode in words, for accessibility.
    public var mode: String
    public var menu: [MenuNode]

    public init(pid: Int32, inUse: Bool, mode: String, menu: [MenuNode]) {
        self.pid = pid
        self.inUse = inUse
        self.mode = mode
        self.menu = menu
    }

    public func json() -> String {
        (try? JSONEncoder().encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
}

/// Whether T-Input shows its own menu bar item: only while it is the selected input source and no running T-Agent.app has
/// said that it shows the merged one.
public struct MergeState: Equatable {
    public private(set) var appPid: Int32?
    public var selected = false

    public init() {}

    public var ownItemVisible: Bool { selected && appPid == nil }

    /// An answer of the app with `pid`. True when it is a new process, which is then to be watched.
    public mutating func shown(by pid: Int32) -> Bool {
        if appPid == pid { return false }
        appPid = pid
        return true
    }

    /// A process ended; a late end of an earlier app changes nothing.
    public mutating func exited(_ pid: Int32) {
        if appPid == pid { appPid = nil }
    }
}

/// A click on T-Input's own menu bar item, the same as on T-Agent.app's icon (`statusClickCommand` in StatusMenu.swift).
public enum ItemClick {
    /// A plain left click changes the mode; a right, Control- or Option-click and a press that is no click open the menu.
    public static func switchesMode(leftButton: Bool, control: Bool, option: Bool, command: Bool) -> Bool {
        leftButton && !control && !option && !command
    }
}
