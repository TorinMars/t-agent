// T-Agent.app: one menu bar item with the T-Input input method. T-Input says its mode and its menu entries; the app shows
// the entries in its own item's menu, sends a chosen command id back, and switches its icon to the input mode while T-Input is
// the selected input source ("The mode in the menu bar" and "One menu bar item with T-Agent.app" in docs/design/input.md).
// The names are those of apps/input-macos/Sources/TInputKit/AgentLink.swift (test/input-app.test.js). See main.swift.
import AppKit
import Carbon

/// What the link needs from the system; --self-test gives fakes.
struct InputTransport {
    var ownPid: Int32
    var post: (String, [String: Any]) -> Void
    var observe: (String, @escaping ([AnyHashable: Any]) -> Void) -> Void
    var alive: (Int32) -> Bool
    /// Calls the block once when the process ends.
    var watch: (Int32, @escaping () -> Void) -> Cancellable
    /// Lets T-Input bring the dialog of a command to the front.
    var yieldActivation: () -> Void
    /// T-Input is the selected keyboard input source of the system, whether or not a text field is active.
    var inputSelected: () -> Bool
    /// Calls the block at every change of the selected keyboard input source.
    var observeSelection: (@escaping () -> Void) -> Void
}

struct InputNode: Decodable, Equatable {
    var title: String
    var command: String?
    var enabled: Bool
    var checked: Bool
    var badge: String?
    var children: [InputNode]?
}

struct InputState: Decodable, Equatable {
    var pid: Int32
    var inUse: Bool
    var mode: String
    var menu: [InputNode]
}

/// The state in `text`, nil when it is not one the menu bar can show.
func parseInputState(_ text: String) -> InputState? {
    guard text.utf8.count <= 65536, let state = try? JSONDecoder().decode(InputState.self, from: Data(text.utf8)),
          state.pid > 0, state.menu.count <= 40 else { return nil }
    return state
}

/// The mode by the checked entry of the menu, which every version of T-Input sends; nil when none is checked.
func inputModeIsEnglish(_ state: InputState) -> Bool? {
    guard let checked = state.menu.first(where: { $0.checked && ($0.command == "mode.pinyin" || $0.command == "mode.english") }) else { return nil }
    return checked.command == "mode.english"
}

/// The "T-Input" group of the menu, empty while T-Input is not in use.
func inputMenuEntries(_ state: InputState?) -> [MenuEntry] {
    guard let state = state, state.inUse, !state.menu.isEmpty else { return [] }
    func entry(_ node: InputNode, depth: Int) -> MenuEntry {
        var made = MenuEntry(title: node.title, command: node.command.map { .input($0) } ?? .none, enabled: node.enabled, checked: node.checked)
        made.badge = node.badge ?? ""
        if depth < 2 { made.children = (node.children ?? []).prefix(40).map { entry($0, depth: depth + 1) } }
        return made
    }
    return [MenuEntry(title: "T-Input", enabled: false)] + state.menu.map { entry($0, depth: 0) }
}

final class InputLink {
    static let stateName = "local.t-agent.input.state"
    static let queryName = "local.t-agent.input.query"
    static let shownName = "local.t-agent.input.shown"
    static let commandName = "local.t-agent.input.command"
    static let jsonKey = "json"
    static let pidKey = "pid"
    static let commandKey = "command"
    static let inputBundleID = "com.torinmars.inputmethod.TInput"

    private let transport: InputTransport
    private var watched: (pid: Int32, watch: Cancellable)?
    private(set) var state: InputState?
    /// The last mode T-Input said. English until it says one, and again when it ends: a new T-Input starts in English.
    private(set) var english = true
    var onChange: () -> Void = {}

    init(transport: InputTransport) {
        self.transport = transport
    }

    /// Listens, and asks a T-Input that already runs for its state.
    func start() {
        transport.observe(Self.stateName) { [weak self] info in self?.received(info) }
        transport.observeSelection { [weak self] in self?.onChange() }
        transport.post(Self.queryName, [:])
    }

    /// The icon: by the selected input source only, so it does not change between text fields or apps.
    var mark: MenuBarMark {
        guard transport.inputSelected() else { return .app }
        return english ? .english : .chinese
    }

    /// The command that changes the mode: only while the icon shows it and T-Input has said its state. A text field does not
    /// have to be active.
    var toggleCommand: String? {
        guard state != nil, mark != .app else { return nil }
        return english ? "mode.pinyin" : "mode.english"
    }

    private func received(_ info: [AnyHashable: Any]) {
        guard let text = info[Self.jsonKey] as? String, let next = parseInputState(text), transport.alive(next.pid) else { return }
        let changed = state != next
        state = next
        english = inputModeIsEnglish(next) ?? english
        if watched?.pid != next.pid {
            watched?.watch.cancel()
            watched = (next.pid, transport.watch(next.pid) { [weak self] in self?.ended(next.pid) })
        }
        if changed { onChange() }
        // Every state is answered: T-Input has a menu bar item of its own while no app answers, and hides it for this.
        transport.post(Self.shownName, [Self.pidKey: Int(transport.ownPid)])
    }

    private func ended(_ pid: Int32) {
        guard state?.pid == pid else { return }
        state = nil
        english = true
        watched = nil
        onChange()
    }

    func send(_ command: String) {
        transport.yieldActivation()
        transport.post(Self.commandName, [Self.commandKey: command])
    }
}

/// Holds the observers of the distributed notifications, which are delivered even while the app is in the background.
private final class DistributedObserver: NSObject {
    let block: ([AnyHashable: Any]) -> Void
    init(_ name: String, _ block: @escaping ([AnyHashable: Any]) -> Void) {
        self.block = block
        super.init()
        DistributedNotificationCenter.default().addObserver(self, selector: #selector(received(_:)), name: Notification.Name(name),
                                                            object: nil, suspensionBehavior: .deliverImmediately)
    }
    @objc func received(_ note: Notification) { block(note.userInfo ?? [:]) }
}

private final class ProcessWatch: Cancellable {
    let source: DispatchSourceProcess
    init(_ pid: Int32, _ ended: @escaping () -> Void) {
        source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        source.setEventHandler(handler: ended)
        source.resume()
    }
    func cancel() { source.cancel() }
}

func liveInputTransport() -> InputTransport {
    var observers: [DistributedObserver] = []
    return InputTransport(
        ownPid: getpid(),
        post: { name, info in
            DistributedNotificationCenter.default().postNotificationName(Notification.Name(name), object: nil, userInfo: info,
                                                                         deliverImmediately: true)
        },
        observe: { name, block in observers.append(DistributedObserver(name, block)) },
        alive: { kill($0, 0) == 0 },
        watch: { pid, ended in ProcessWatch(pid, ended) },
        yieldActivation: {
            if #available(macOS 14.0, *) { NSApp.yieldActivation(toApplicationWithBundleIdentifier: InputLink.inputBundleID) }
        },
        inputSelected: {
            guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
                  let raw = TISGetInputSourceProperty(source, kTISPropertyBundleID) else { return false }
            return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String == InputLink.inputBundleID
        },
        observeSelection: { block in
            observers.append(DistributedObserver(kTISNotifySelectedKeyboardInputSourceChanged as String, { _ in block() }))
        })
}
