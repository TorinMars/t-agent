// T-Agent.app: the content of the "Screenshot Shortcuts" window: one row per action that records a new combination, clear
// buttons, the reset to the default keys, Cancel and Save. A view without a window of its own, so --self-test and --snip-preview
// drive it offscreen; SnipLive.swift puts it in a window and hands it the key presses. See main.swift.
import AppKit

final class SnipShortcutView: NSView {
    static let size = CGSize(width: 400, height: 216)

    private(set) var keys: SnipShortcuts
    /// The row that records, if any.
    private(set) var recording: SnipHotKeyAction?
    private(set) var problem = ""
    /// Save gives the keys, Cancel nil.
    var onDone: (SnipShortcuts?) -> Void = { _ in }
    private let character: (UInt32) -> String?
    private(set) var recorders: [SnipHotKeyAction: NSButton] = [:]
    private(set) var clears: [SnipHotKeyAction: NSButton] = [:]
    private(set) var resetButton = NSButton()
    private(set) var cancelButton = NSButton()
    private(set) var saveButton = NSButton()
    private let message = NSTextField(labelWithString: "")

    init(keys: SnipShortcuts, character: @escaping (UInt32) -> String?) {
        self.keys = keys
        self.character = character
        super.init(frame: NSRect(origin: .zero, size: Self.size))
        appearance = NSAppearance(named: .darkAqua)
        for (index, action) in SnipHotKeyAction.allCases.enumerated() {
            let y = 16 + CGFloat(index) * 40
            let title = NSTextField(labelWithString: action.title)
            title.frame = NSRect(x: 16, y: y + 6, width: 160, height: 16)
            addSubview(title)
            let recorder = button("", #selector(record(_:)), NSRect(x: 180, y: y, width: 164, height: 28), tag: action)
            recorder.toolTip = "Click, then press the keys"
            recorders[action] = recorder
            let clear = button("\u{2715}", #selector(clear(_:)), NSRect(x: 352, y: y, width: 32, height: 28), tag: action)
            clear.isBordered = false
            clear.toolTip = "Remove this shortcut"
            clear.setAccessibilityLabel("Remove the shortcut of \(action.title)")
            clears[action] = clear
        }
        message.frame = NSRect(x: 16, y: 140, width: 368, height: 16)
        message.font = .systemFont(ofSize: 12)
        addSubview(message)
        resetButton = button("Reset to \(snipPresetTitle(.standard, character: character))", #selector(reset), NSRect(x: 10, y: 170, width: 180, height: 32))
        cancelButton = button("Cancel", #selector(cancel), NSRect(x: 218, y: 170, width: 84, height: 32))
        cancelButton.keyEquivalent = "\u{1b}"
        saveButton = button("Save", #selector(save), NSRect(x: 306, y: 170, width: 84, height: 32))
        saveButton.keyEquivalent = "\r"
        refresh()
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        bounds.fill()
    }

    private func button(_ title: String, _ action: Selector, _ frame: NSRect, tag: SnipHotKeyAction? = nil) -> NSButton {
        let made = NSButton(title: title, target: self, action: action)
        made.bezelStyle = .rounded
        made.frame = frame
        made.tag = tag.map { Int($0.rawValue) } ?? 0
        addSubview(made)
        return made
    }

    private func action(of sender: NSButton) -> SnipHotKeyAction? { SnipHotKeyAction(rawValue: UInt32(sender.tag)) }

    @objc private func record(_ sender: NSButton) {
        guard let chosen = action(of: sender) else { return }
        recording = recording == chosen ? nil : chosen
        problem = ""
        refresh()
    }

    @objc private func clear(_ sender: NSButton) {
        guard let chosen = action(of: sender) else { return }
        keys[chosen] = nil
        stopRecording()
    }

    @objc private func reset() {
        keys = snipShortcuts(.standard)
        stopRecording()
    }

    @objc private func cancel() { onDone(nil) }

    @objc private func save() { onDone(keys) }

    func stopRecording() {
        recording = nil
        problem = ""
        refresh()
    }

    /// A key press; false when no row records, so the window handles it as usual.
    func press(keyCode: UInt16, flags: NSEvent.ModifierFlags) -> Bool {
        guard let action = recording else { return false }
        switch snipRecordStep(keyCode: keyCode, flags: flags, action: action, keys: keys, character: character) {
        case .cancel:
            stopRecording()
        case .refuse(let why):
            problem = why
            refresh()
        case .accept(let shortcut):
            keys[action] = shortcut
            stopRecording()
        }
        return true
    }

    private func refresh() {
        for action in SnipHotKeyAction.allCases {
            let label = keys[action].map { snipHotKey(action, $0, character: character).label }
            recorders[action]?.title = recording == action ? "Press keys\u{2026}" : label ?? "None"
            recorders[action]?.contentTintColor = recording == action ? .controlAccentColor : nil
            clears[action]?.isHidden = keys[action] == nil
        }
        message.stringValue = !problem.isEmpty ? problem : recording != nil ? "Esc cancels the recording." : ""
        message.textColor = problem.isEmpty ? .secondaryLabelColor : .systemOrange
        needsDisplay = true
    }

    var messageText: String { message.stringValue }
}
