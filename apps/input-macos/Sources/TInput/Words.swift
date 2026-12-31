import AppKit
import CryptoKit
import TInputKit
import TInputRime

/// The learned words in the input menu: export, import, word sync, the devices on T-Agent and clearing ("Learned words" in docs/design/input.md).
/// The dictionary is read and written on the main thread, never while something is composed; requests run off it.
final class Words {
    struct Actions {
        let sync, now, export, load, devices, clear, wipe: Selector

        func selector(for command: String?) -> Selector? {
            switch command.flatMap(AgentCommand.init(rawValue:)) {
            case .wordSync: return sync
            case .syncNow: return now
            case .exportWords: return export
            case .importWords: return load
            case .wordDevices: return devices
            case .clearWords: return clear
            case .wipeWords: return wipe
            default: return nil
            }
        }
    }

    /// The entries changed (sync turned on or off, a round began or ended).
    var onChange: () -> Void = {}

    private static let enabledKey = "wordSync"
    private static let stateKey = "wordSyncState"
    private static let problemKey = "wordSyncProblem"

    private let queue = DispatchQueue(label: "t-input.words")
    private let record = WordsRecord(ledger: AppContext.userData.deletingLastPathComponent().appendingPathComponent("words/ledger.tsv"))
    private var typedSince = 0
    private var running = false { didSet { onChange() } }
    private var timer: Timer?

    /// A round with T-Agent is running.
    var syncing: Bool { running }

    private var enabled: Bool {
        get { UserDefaults.standard.bool(forKey: Self.enabledKey) }
        set {
            UserDefaults.standard.set(newValue, forKey: Self.enabledKey)
            onChange()
        }
    }

    private var state: SyncState {
        get {
            if let data = UserDefaults.standard.data(forKey: Self.stateKey), let saved = try? JSONDecoder().decode(SyncState.self, from: data) { return saved }
            var bytes = [UInt8](repeating: 0, count: 16)
            for index in bytes.indices { bytes[index] = UInt8.random(in: .min ... .max) }
            let fresh = SyncState(device: bytes.map { String(format: "%02x", $0) }.joined())
            self.state = fresh
            return fresh
        }
        set {
            UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: Self.stateKey)
            onChange()
        }
    }

    private var problem: String? {
        get { UserDefaults.standard.string(forKey: Self.problemKey) }
        set {
            UserDefaults.standard.set(newValue, forKey: Self.problemKey)
            onChange()
        }
    }

    /// Sync was turned on or off: the next round joins anew.
    private func reset() {
        state = SyncState(device: state.device, last: state.last)
        problem = nil
    }

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 600, repeats: true) { [weak self] _ in self?.maybeSync() }
    }

    func typed() { typedSince += 1 }

    func maybeSync() {
        guard enabled, WordSync.due(now: Date().timeIntervalSince1970, last: state.last, typed: typedSince) else { return }
        sync(tell: false)
    }

    // MARK: - The menu

    /// The word entries of every menu that shows them: the input menus here and the one of T-Agent.app.
    func entries() -> [MenuNode] {
        func text(_ key: String) -> String { NSLocalizedString(key, comment: "words") }
        var nodes = [MenuNode(text("Word sync"), .wordSync, checked: enabled)]
        if enabled {
            nodes.append(MenuNode(text("Sync now"), .syncNow, enabled: !running))
            let last = state.last
            nodes.append(MenuNode(last == 0 ? text("Never synced")
                                            : String(format: text("Last sync: %@"), DateFormatter.localizedString(from: Date(timeIntervalSince1970: last), dateStyle: .short, timeStyle: .short)), enabled: false))
        }
        if let problem { nodes.append(MenuNode(Self.explain(problem), enabled: false)) }
        nodes += [MenuNode(text("Export words…"), .exportWords), MenuNode(text("Import words…"), .importWords),
                  MenuNode(text("Devices on T-Agent…"), .wordDevices), MenuNode(text("Clear learned words…"), .clearWords),
                  MenuNode(text("Delete words on T-Agent…"), .wipeWords)]
        return nodes
    }

    func addItems(to menu: NSMenu, target: AnyObject, actions: Actions) {
        menu.addItem(.separator())
        for node in entries() {
            let action = node.enabled ? actions.selector(for: node.command) : nil
            let item = NSMenuItem(title: node.title, action: action, keyEquivalent: "")
            item.target = target
            item.isEnabled = action != nil
            item.state = node.checked ? .on : .off
            menu.addItem(item)
        }
    }

    func toggleSync() {
        enabled.toggle()
        reset()
        if enabled { sync(tell: true) }
    }

    func syncNow() { sync(tell: true) }

    // MARK: - The dictionary

    private enum Busy: Error { case busy }

    /// Takes `incoming` into the dictionary and answers the record. On the main thread.
    private func merge(_ incoming: [Word]) throws -> [Word] {
        guard let library = AppContext.shared.library, !library.isDeploying, !AppContext.shared.composing else { throw Busy.busy }
        return try record.merge(incoming, now: Int64(Date().timeIntervalSince1970), snapshot: { try library.userWordsSnapshot() },
                                write: { try library.writeUserWords($0) })
    }

    // MARK: - Files

    func exportFile() {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "t-input-words.tsv"
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let words = try merge([]).filter(\.alive)
            try Data(WordBook.format(words).utf8).write(to: url, options: .atomic)
            tell(String(format: NSLocalizedString("Words written: %d", comment: "words"), words.count))
        } catch {
            tell(Self.message(error))
        }
    }

    func importFile() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let size = (try url.resourceValues(forKeys: [.fileSizeKey])).fileSize ?? 0
            if size > WordBook.maxBytes { throw WordFileProblem.tooLarge }
            let words = try WordBook.parse(String(contentsOf: url, encoding: .utf8)).filter(\.alive)
            _ = try merge(words)
            tell(String(format: NSLocalizedString("Words read: %d", comment: "words"), words.count))
        } catch {
            tell(Self.message(error))
        }
    }

    func clear() {
        guard confirm(NSLocalizedString("The words this Mac learned are removed and word sync turns off here. Words already on other devices stay there.", comment: "words"),
                      button: NSLocalizedString("Clear", comment: "words")) else { return }
        do {
            guard let library = AppContext.shared.library, !AppContext.shared.composing else { throw Busy.busy }
            try library.clearUserWords()
            if FileManager.default.fileExists(atPath: record.ledger.path) { try FileManager.default.removeItem(at: record.ledger) }
        } catch {
            return tell(Self.message(error))
        }
        enabled = false
        reset()
        // The snapshot of this Mac goes too, when T-Agent can be reached.
        let device = state.device
        queue.async { try? EngineWords().remove(device) }
        tell(NSLocalizedString("The learned words of this Mac were cleared.", comment: "words"))
    }

    // MARK: - T-Agent

    private func sync(tell report: Bool) {
        guard enabled, !running else { return }
        running = true
        let before = state
        let name = Host.current().localizedName ?? "Mac"
        queue.async { [weak self] in
            let (next, outcome) = WordSync.round(state: before, name: name, remote: EngineWords(), now: Date().timeIntervalSince1970, hash: Self.hash) { incoming in
                try DispatchQueue.main.sync {
                    guard let self else { throw WordFault("FAILED") }
                    do { return WordBook.format(try self.merge(incoming)) } catch is Busy { throw WordFault("BUSY") }
                }
            }
            DispatchQueue.main.async { self?.finished(next, outcome, report: report) }
        }
    }

    private func finished(_ next: SyncState, _ outcome: SyncOutcome, report: Bool) {
        running = false
        guard enabled else { return }
        var said: String
        switch outcome {
        case .done:
            state = next
            typedSince = 0
            problem = nil
            said = NSLocalizedString("Words synced.", comment: "words")
        case .off(let why):
            enabled = false
            reset()
            problem = why == .deleted ? "INPUT_WORDS_DELETED" : "INPUT_WORDS_DEVICE_REMOVED"
            said = Self.explain(problem!)
        case .failed(let code):
            problem = code
            said = Self.explain(code)
        }
        if report { tell(said) }
    }

    func removeDevice() {
        ask({ try $0.list() }) { [weak self] listing in
            guard let self else { return }
            guard !listing.devices.isEmpty else { return self.tell(NSLocalizedString("T-Agent holds no words.", comment: "words")) }
            let own = self.state.device
            let popup = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 280, height: 26))
            for device in listing.devices {
                let name = device.id == own ? String(format: NSLocalizedString("%@ (this Mac)", comment: "words"), device.name) : device.name
                // Added through the menu: two devices may have the same name.
                popup.menu?.addItem(NSMenuItem(title: "\(name) · \(device.words)", action: nil, keyEquivalent: ""))
            }
            let alert = NSAlert()
            alert.messageText = NSLocalizedString("Remove a device", comment: "words")
            alert.informativeText = NSLocalizedString("Its words are deleted from T-Agent and its word sync turns off. The words on the device stay.", comment: "words")
            alert.accessoryView = popup
            alert.addButton(withTitle: NSLocalizedString("Cancel", comment: "words"))
            alert.addButton(withTitle: NSLocalizedString("Remove", comment: "words")).hasDestructiveAction = true
            NSApp.activate(ignoringOtherApps: true)
            guard alert.runModal() == .alertSecondButtonReturn, popup.indexOfSelectedItem >= 0 else { return }
            let chosen = listing.devices[popup.indexOfSelectedItem]
            self.ask({ try $0.remove(chosen.id) }) { [weak self] in
                if chosen.id == own {
                    self?.enabled = false
                    self?.reset()
                }
                self?.tell(NSLocalizedString("The device was removed.", comment: "words"))
            }
        }
    }

    func deleteOnAgent() {
        guard confirm(NSLocalizedString("The words of every device are deleted from T-Agent, and word sync turns off on every device. The words on the devices stay.", comment: "words"),
                      button: NSLocalizedString("Delete", comment: "words")) else { return }
        ask({ try $0.removeAll() }) { [weak self] in
            self?.enabled = false
            self?.reset()
            self?.tell(NSLocalizedString("T-Agent no longer holds any words.", comment: "words"))
        }
    }

    private func ask<T>(_ request: @escaping (WordRemote) throws -> T, then: @escaping (T) -> Void) {
        queue.async { [weak self] in
            let result = Result { try request(EngineWords()) }
            DispatchQueue.main.async {
                switch result {
                case .success(let value): then(value)
                case .failure(let error): self?.tell(Self.explain((error as? WordFault)?.code ?? "FAILED"))
                }
            }
        }
    }

    // MARK: - Messages

    private static func hash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func message(_ error: Error) -> String {
        func text(_ key: String) -> String { NSLocalizedString(key, comment: "words") }
        switch error {
        case WordFileProblem.notAWordFile: return text("This is not a T-Input word file.")
        case WordFileProblem.newer: return text("This file was made by a newer version of T-Input.")
        case WordFileProblem.tooLarge: return text("Too many words: a file holds at most 8 MB.")
        case is Busy: return text("The dictionary is not ready. Try again in a moment.")
        default: return text("The file could not be read or written.")
        }
    }

    private static func explain(_ code: String) -> String {
        func text(_ key: String) -> String { NSLocalizedString(key, comment: "words") }
        switch code {
        case "NOT_RUNNING": return text("T-Agent is not running on this Mac.")
        case "OFFLINE": return text("No connection to T-Agent on this Mac.")
        case "UNAVAILABLE": return text("T-Agent did not accept the request. Restart or update T-Agent.")
        case "BUSY": return text("The dictionary is not ready. Try again in a moment.")
        case "INPUT_WORDS_MAIN_OFFLINE": return text("The main engine is not reachable from T-Agent.")
        case "INPUT_WORDS_MAIN_OLD": return text("The main engine has no word sync: update it.")
        case "INPUT_WORDS_DELETED": return text("The words on T-Agent were deleted, so word sync turned off.")
        case "INPUT_WORDS_DEVICE_REMOVED": return text("This Mac was removed from T-Agent, so word sync turned off.")
        case "INPUT_WORDS_TOO_LARGE": return text("Too many words: a file holds at most 8 MB.")
        case "INPUT_WORDS_TOO_MANY_DEVICES": return text("T-Agent holds 16 devices already: remove one first.")
        default: return text("Word sync did not work. Try again.")
        }
    }

    private func tell(_ message: String) {
        let alert = NSAlert()
        alert.messageText = message
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }

    private func confirm(_ message: String, button: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: NSLocalizedString("Cancel", comment: "words"))
        alert.addButton(withTitle: button).hasDestructiveAction = true
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal() == .alertSecondButtonReturn
    }
}
