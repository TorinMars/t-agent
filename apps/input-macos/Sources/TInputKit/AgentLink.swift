import Foundation

/// What T-Input and T-Agent.app say to each other on this Mac, so that the app's menu bar menu can show the input
/// menu ("One menu bar item with T-Agent.app" in docs/design/input.md). Only the mode, the menu entries and command ids
/// cross; never typed text, candidates or words. apps/macos/InputLink.swift holds the same names (test/input-app.test.js).
public enum AgentLink {
    /// T-Input to the app: its state, as JSON under `jsonKey`.
    public static let stateName = "local.t-agent.input.state"
    /// The app to T-Input: say your state.
    public static let queryName = "local.t-agent.input.query"
    /// The app to T-Input: one chosen menu entry, its id under `commandKey`.
    public static let commandName = "local.t-agent.input.command"
    public static let jsonKey = "json"
    public static let pidKey = "pid"
    public static let commandKey = "command"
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
