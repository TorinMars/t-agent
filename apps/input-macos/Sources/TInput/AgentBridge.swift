import AppKit
import TInputKit

/// The live side of AgentLink: the distributed notifications of this Mac and the watch on the app that answered.
final class AgentBridge: NSObject {
    private(set) var merge = MergeState()
    private var watch: DispatchSourceProcess?
    /// The app asked for the state, or the merge changed.
    var onQuery: () -> Void = {}
    var onMergeChange: () -> Void = {}
    var onCommand: (AgentCommand) -> Void = { _ in }

    func start() {
        let center = DistributedNotificationCenter.default()
        // T-Input is hardly ever the active app, so delivery must not wait for it to become one.
        for (name, action) in [(AgentLink.queryName, #selector(query(_:))), (AgentLink.shownName, #selector(shown(_:))),
                               (AgentLink.commandName, #selector(command(_:)))] {
            center.addObserver(self, selector: action, name: Notification.Name(name), object: nil, suspensionBehavior: .deliverImmediately)
        }
    }

    func publish(inUse: Bool, label: String, mode: String, menu: [MenuNode]) {
        merge.inUse = inUse
        let state = AgentState(pid: getpid(), inUse: inUse, label: label, mode: mode, menu: menu)
        DistributedNotificationCenter.default().postNotificationName(Notification.Name(AgentLink.stateName), object: nil,
                                                                     userInfo: [AgentLink.jsonKey: state.json()], deliverImmediately: true)
    }

    func use(_ inUse: Bool) { merge.inUse = inUse }

    @objc private func query(_ note: Notification) { onQuery() }

    @objc private func shown(_ note: Notification) {
        guard let number = note.userInfo?[AgentLink.pidKey] as? NSNumber else { return }
        let pid = number.int32Value
        guard NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == AgentLink.appBundleID, merge.shown(by: pid) else { return }
        follow(pid)
        onMergeChange()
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
        onMergeChange()
    }

    @objc private func command(_ note: Notification) {
        guard let text = note.userInfo?[AgentLink.commandKey] as? String, let command = AgentCommand(rawValue: text) else { return }
        onCommand(command)
    }
}
