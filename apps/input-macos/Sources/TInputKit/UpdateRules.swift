import Foundation

/// Whether a newer copy of the input method waits on disk ("Updating" in docs/design/input.md). Pure: what is running and what is
/// on disk are given.
public enum UpdateRules {
    /// The Info.plist key with the hash of the build inputs (lib/mac-input-source.js).
    /// Not the Mac app's `TAgentSourceHash`: a running copy of v2.419.0 and earlier ends itself when it finds another value of that
    /// key on disk, so no build writes it any more.
    public static let hashKey = "TAgentInputSourceHash"

    /// The hash of the bundle on disk when it is this input method, built from other sources than the running process.
    public static func waiting(running: String?, disk: [String: Any]?, bundleIdentifier: String?) -> String? {
        guard let disk, let bundleIdentifier, disk["CFBundleIdentifier"] as? String == bundleIdentifier,
              let hash = disk[hashKey] as? String, !hash.isEmpty, hash != running else { return nil }
        return hash
    }
}
