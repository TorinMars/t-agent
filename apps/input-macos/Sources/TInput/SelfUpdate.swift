import AppKit
import TInputKit

/// A replaced bundle takes over the next time the input method starts. This ends the process when nothing would be lost,
/// and offers "Restart to use the new version" meanwhile ("Updating" in docs/design/input.md). Nothing here reads typed text.
final class SelfUpdate {
    private let running = Bundle.main.object(forInfoDictionaryKey: UpdateRules.hashKey) as? String
    /// The controllers of the text fields that are in use.
    private var fields = Set<ObjectIdentifier>()
    private var timer: Timer?

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.exitIfIdle() }
    }

    /// A newer copy is on disk. Read each time: Bundle.main keeps the Info.plist of the running copy.
    var waiting: Bool {
        let plist = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let disk = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any] else { return false }
        return UpdateRules.newerOnDisk(running: running, disk: disk, bundleIdentifier: Bundle.main.bundleIdentifier)
    }

    func activated(_ controller: AnyObject) { fields.insert(ObjectIdentifier(controller)) }

    /// A moment later, so that moving between two fields does not count as not in use.
    func left(_ controller: AnyObject) {
        fields.remove(ObjectIdentifier(controller))
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.exitIfIdle() }
    }

    func closed(_ controller: AnyObject) { fields.remove(ObjectIdentifier(controller)) }

    private func exitIfIdle() {
        let context = AppContext.shared
        guard UpdateRules.mayExit(newer: waiting, active: !fields.isEmpty, composing: context.composing, voice: context.voice.showing,
                                  dialog: NSApp.modalWindow != nil, busy: context.words.syncing) else { return }
        NSApp.terminate(nil)
    }

    /// The menu item: what is composed goes into the field as it is, then the process ends.
    func restartNow() {
        AppContext.shared.voice.cancel()
        AppContext.shared.active?.commitForRestart()
        // Not from inside the menu's action.
        DispatchQueue.main.async { NSApp.terminate(nil) }
    }

    static var menuTitle: String { NSLocalizedString("Restart to use the new version", comment: "input menu") }
}
