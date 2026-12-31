import Foundation

/// The decisions of the one-click restart after an update ("Updating" in docs/design/input.md). Pure: apps, times and what is on
/// screen are given. Of an app only its bundle identifier is ever stored.
public enum RestartRules {
    /// How long an app gets to end after the normal quit, before it is left alone.
    public static let quitTimeout: TimeInterval = 30
    /// A saved plan older than this is dropped.
    public static let planLifetime: TimeInterval = 300
    /// The menu bar apps and the Dock apps; a background-only process is never touched.
    public enum Kind { case regular, menuBar, background }

    public struct App: Equatable {
        public let bundleIdentifier: String
        public let name: String
        public let kind: Kind
        /// The bundle's path, only to tell system parts and helpers from the person's apps. Never stored.
        public let path: String

        public init(bundleIdentifier: String, name: String, kind: Kind, path: String) {
            self.bundleIdentifier = bundleIdentifier
            self.name = name
            self.kind = kind
            self.path = path
        }
    }

    /// Never quit, whatever they are.
    private static let left: Set<String> = [
        "com.apple.finder", "com.apple.dock", "com.apple.systemuiserver", "com.apple.loginwindow", "com.apple.Spotlight",
        "com.apple.notificationcenterui", "com.apple.controlcenter",
    ]

    /// Dock apps, and menu bar apps of the person: they have text fields too and lose the input method the same way. Not Finder,
    /// system parts, helpers inside another app, other input methods or T-Input.
    static func ordinary(_ app: App, own: String) -> Bool {
        let id = app.bundleIdentifier
        if id.isEmpty || id == own || left.contains(id) || app.kind == .background { return false }
        if !app.path.hasSuffix(".app") || app.path.hasPrefix("/System/Library/") || app.path.contains("/Input Methods/") { return false }
        if app.kind == .menuBar {
            if id.hasPrefix("com.apple.") || app.path.hasPrefix("/System/") { return false }
            if app.path.dropLast(4).contains(".app/") { return false }
        }
        return true
    }

    /// The apps to quit and open again: those whose fields used this process, still running, one of each, by name.
    public static func needingRestart(used: Set<String>, running: [App], own: String) -> [App] {
        var seen: Set<String> = []
        return running.filter { used.contains($0.bundleIdentifier) && ordinary($0, own: own) && seen.insert($0.bundleIdentifier).inserted }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    /// What is on screen or being typed that the notice must not cover or disturb.
    public struct Screen {
        public var composing, voice, secure, dialog: Bool
        public init(composing: Bool = false, voice: Bool = false, secure: Bool = false, dialog: Bool = false) {
            self.composing = composing
            self.voice = voice
            self.secure = secure
            self.dialog = dialog
        }
        public var free: Bool { !(composing || voice || secure || dialog) }
    }

    /// The notice comes by itself once per new version; `shown` is the version it last came for.
    public static func appearsByItself(waiting: String?, shown: String?) -> Bool {
        guard let waiting else { return false }
        return waiting != shown
    }

    /// Waiting for the quit apps: nil while some still run and there is time, else the ones that are left alone.
    public static func leftRunning(asked: [String], running: Set<String>, waited: TimeInterval) -> [String]? {
        let still = asked.filter(running.contains)
        return still.isEmpty || waited >= quitTimeout ? still : nil
    }

    /// What the next process has to do: open `reopen` again and name `later`, the apps that did not quit.
    public struct Plan: Equatable {
        public var reopen: [String]
        public var later: [String]
        public var saved: TimeInterval

        public init(reopen: [String], later: [String], saved: TimeInterval) {
            self.reopen = reopen
            self.later = later
            self.saved = saved
        }

        public var stored: [String: Any] { ["reopen": reopen, "later": later, "saved": saved] }

        /// nil for nothing, something else, or an old plan.
        public static func read(_ stored: Any?, now: TimeInterval) -> Plan? {
            guard let values = stored as? [String: Any], let reopen = values["reopen"] as? [String],
                  let later = values["later"] as? [String], let saved = values["saved"] as? TimeInterval,
                  now - saved >= 0, now - saved <= planLifetime else { return nil }
            return Plan(reopen: reopen, later: later, saved: saved)
        }

        /// An app that runs again was opened by the person: it is left as it is.
        public func toOpen(running: Set<String>) -> [String] { reopen.filter { !running.contains($0) } }
    }
}
