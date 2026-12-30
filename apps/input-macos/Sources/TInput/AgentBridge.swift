import AppKit
import TInputKit

/// The live side of AgentLink: the distributed notifications of this Mac.
final class AgentBridge: NSObject {
    /// The app asked for the state.
    var onQuery: () -> Void = {}
    var onCommand: (AgentCommand) -> Void = { _ in }

    func start() {
        let center = DistributedNotificationCenter.default()
        // T-Input is hardly ever the active app, so delivery must not wait for it to become one.
        for (name, action) in [(AgentLink.queryName, #selector(query(_:))), (AgentLink.commandName, #selector(command(_:)))] {
            center.addObserver(self, selector: action, name: Notification.Name(name), object: nil, suspensionBehavior: .deliverImmediately)
        }
    }

    func publish(inUse: Bool, mode: String, menu: [MenuNode]) {
        let state = AgentState(pid: getpid(), inUse: inUse, mode: mode, menu: menu)
        DistributedNotificationCenter.default().postNotificationName(Notification.Name(AgentLink.stateName), object: nil,
                                                                     userInfo: [AgentLink.jsonKey: state.json()], deliverImmediately: true)
    }

    @objc private func query(_ note: Notification) { onQuery() }

    @objc private func command(_ note: Notification) {
        guard let text = note.userInfo?[AgentLink.commandKey] as? String, let command = AgentCommand(rawValue: text) else { return }
        onCommand(command)
    }
}
