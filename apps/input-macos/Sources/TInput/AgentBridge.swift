import AppKit
import Carbon
import TInputKit

/// The live side of AgentLink: the distributed notifications of this Mac, the watch on the app that answered and the
/// system's selected input source.
final class AgentBridge: NSObject {
    private(set) var merge = MergeState()
    private var watch: DispatchSourceProcess?
    /// The app asked for the state.
    var onQuery: () -> Void = {}
    /// The selected input source or the app that shows the merged item changed.
    var onItemChange: () -> Void = {}
    /// The selected input source changed: whether it is T-Input now.
    var onSelectionChange: (Bool) -> Void = { _ in }
    var onCommand: (AgentCommand) -> Void = { _ in }

    func start() {
        let center = DistributedNotificationCenter.default()
        // T-Input is hardly ever the active app, so delivery must not wait for it to become one.
        for (name, action) in [(AgentLink.queryName, #selector(query(_:))), (AgentLink.shownName, #selector(shown(_:))),
                               (AgentLink.commandName, #selector(command(_:))),
                               (kTISNotifySelectedKeyboardInputSourceChanged as String, #selector(selectionChanged(_:)))] {
            center.addObserver(self, selector: action, name: Notification.Name(name), object: nil, suspensionBehavior: .deliverImmediately)
        }
        readSelection()
    }

    func publish(inUse: Bool, mode: String, menu: [MenuNode]) {
        let state = AgentState(pid: getpid(), inUse: inUse, mode: mode, menu: menu)
        DistributedNotificationCenter.default().postNotificationName(Notification.Name(AgentLink.stateName), object: nil,
                                                                     userInfo: [AgentLink.jsonKey: state.json()], deliverImmediately: true)
    }

    /// Whether T-Input is the selected keyboard input source, whether or not a text field is active.
    func readSelection() {
        var selected = false
        if let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
           let raw = TISGetInputSourceProperty(source, kTISPropertyBundleID) {
            selected = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String == Bundle.main.bundleIdentifier
        }
        merge.selected = selected
    }

    @objc private func selectionChanged(_ note: Notification) {
        readSelection()
        onSelectionChange(merge.selected)
        onItemChange()
    }

    @objc private func query(_ note: Notification) { onQuery() }

    @objc private func shown(_ note: Notification) {
        guard let number = note.userInfo?[AgentLink.pidKey] as? NSNumber else { return }
        let pid = number.int32Value
        guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == AgentLink.appBundleID, merge.shown(by: pid) else { return }
        follow(pid)
        onItemChange()
    }

    private func follow(_ pid: Int32) {
        watch?.cancel()
        let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        source.setEventHandler { [weak self] in self?.ended(pid) }
        watch = source
        source.resume()
        // It may have ended before the watch began.
        if kill(pid, 0) != 0 { ended(pid) }
    }

    private func ended(_ pid: Int32) {
        merge.exited(pid)
        onItemChange()
    }

    @objc private func command(_ note: Notification) {
        guard let text = note.userInfo?[AgentLink.commandKey] as? String, let command = AgentCommand(rawValue: text) else { return }
        onCommand(command)
    }
}
