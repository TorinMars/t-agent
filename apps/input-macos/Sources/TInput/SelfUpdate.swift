import AppKit
import TInputKit

/// A replaced bundle takes over at the next login. Nothing ends this process by itself: apps that are open lose an input method
/// that was restarted (they type English only until they are quit and opened again). The person may choose the restart in the
/// input menu, after being told that ("Updating" in docs/design/input.md). Nothing here reads typed text.
final class SelfUpdate {
    private let running = Bundle.main.object(forInfoDictionaryKey: UpdateRules.hashKey) as? String

    /// A newer copy is on disk. Read each time: Bundle.main keeps the Info.plist of the running copy.
    var waiting: Bool {
        let plist = Bundle.main.bundleURL.appendingPathComponent("Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist),
              let disk = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any] else { return false }
        return UpdateRules.newerOnDisk(running: running, disk: disk, bundleIdentifier: Bundle.main.bundleIdentifier)
    }

    /// The menu item: asks first; then what is composed goes into the field as it is and the process ends.
    func restartOnRequest() {
        // Not from inside the menu's action: the question waits for an answer.
        RunLoop.main.perform(inModes: [.default]) {
            guard NSApp.modalWindow == nil else { return }
            AppContext.shared.voice.cancel()
            AppContext.shared.active?.commitForRestart()
            let alert = NSAlert()
            alert.messageText = NSLocalizedString("Restart T-Input now?", comment: "update")
            alert.informativeText = NSLocalizedString("Apps that are already open can then type English only, until you quit and reopen them. If you do not restart, the new version starts at your next login.", comment: "update")
            alert.addButton(withTitle: NSLocalizedString("Cancel", comment: "update"))
            alert.addButton(withTitle: NSLocalizedString("Restart", comment: "update")).hasDestructiveAction = true
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertSecondButtonReturn { NSApp.terminate(nil) }
        }
    }

    static var menuTitle: String { NSLocalizedString("Restart to use the new version…", comment: "input menu") }
}
