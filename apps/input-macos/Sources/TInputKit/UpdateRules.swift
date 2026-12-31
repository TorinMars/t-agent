import Foundation

/// When a newer copy of the input method waits on disk and when this process may end so that macOS starts it
/// ("Updating" in docs/design/input.md). Pure: what is running and what is on disk are given.
public enum UpdateRules {
    /// The Info.plist key with the hash of the build inputs (lib/mac-input-source.js).
    public static let hashKey = "TAgentSourceHash"

    /// The bundle on disk is this input method, built from other sources than the running process.
    public static func newerOnDisk(running: String?, disk: [String: Any]?, bundleIdentifier: String?) -> Bool {
        guard let disk, let bundleIdentifier, disk["CFBundleIdentifier"] as? String == bundleIdentifier,
              let hash = disk[hashKey] as? String, !hash.isEmpty else { return false }
        return hash != running
    }

    /// Ending the process loses nothing: no field is in use, nothing is composed, no voice take, dialog or word sync runs.
    public static func mayExit(newer: Bool, active: Bool, composing: Bool, voice: Bool, dialog: Bool, busy: Bool) -> Bool {
        newer && !active && !composing && !voice && !dialog && !busy
    }
}
