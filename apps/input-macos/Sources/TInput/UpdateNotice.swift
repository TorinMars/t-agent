import AppKit

/// The notice of a waiting version, at the top right. It takes no keyboard focus: the panel never becomes key, its buttons
/// answer the first click.
final class UpdateNotice {
    private lazy var window: NSPanel = {
        let panel = QuietPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)
        return panel
    }()
    private var shown: Content?

    struct Content: Equatable {
        var title: String
        var text: String
        var names: [String] = []
        var warning: String?
        /// The titles of the buttons, the dismissive one first; the second is the action.
        var buttons: [String] = []

        static func offer(_ names: [String]) -> Content {
            Content(title: text("A new version of T-Input is ready"),
                    text: text(names.isEmpty ? "T-Input will restart." : "T-Input will restart. These apps will be quit and opened again:"),
                    names: names,
                    warning: names.isEmpty ? nil : text("Tasks running inside these apps, such as terminal commands in an editor, will stop."),
                    buttons: [text("Later"), text("Restart")])
        }
        static var working: Content {
            Content(title: text("Restarting T-Input"), text: text("Quitting apps… An app that asks about unsaved work waits for your answer."))
        }
        static func reopenLater(_ names: [String]) -> Content {
            Content(title: text("Reopen these apps later"),
                    text: text("They did not quit in time and were left alone. Quit and reopen them: until then they type English only."),
                    names: names, buttons: [text("OK")])
        }
        static var failed: Content {
            Content(title: text("T-Input could not restart"), text: text("The new version starts at your next login."), buttons: [text("OK")])
        }
        private static func text(_ key: String) -> String { NSLocalizedString(key, comment: "update") }
    }

    /// `pressed` gets the button's index.
    func show(_ content: Content, pressed: @escaping (Int) -> Void) {
        if shown == content && window.isVisible { return }
        shown = content
        let view = UpdateNoticeView(content: content, pressed: pressed)
        window.contentView = view
        let screen = NSScreen.main?.visibleFrame ?? .zero
        window.setFrame(NSRect(x: screen.maxX - view.frame.width - 12, y: screen.maxY - view.frame.height - 12,
                               width: view.frame.width, height: view.frame.height), display: true)
        window.orderFrontRegardless()
        window.invalidateShadow()
    }

    func hide() {
        guard shown != nil else { return }
        window.orderOut(nil)
    }

    func close() {
        hide()
        shown = nil
    }
}

private final class QuietPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class FirstClickButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The notice itself, in the candidate window's dark look; it sizes itself.
final class UpdateNoticeView: NSView {
    private static let width: CGFloat = 352
    private static let inset: CGFloat = 16
    private let pressed: (Int) -> Void

    init(content: UpdateNotice.Content, pressed: @escaping (Int) -> Void) {
        self.pressed = pressed
        super.init(frame: NSRect(x: 0, y: 0, width: Self.width, height: 0))
        appearance = NSAppearance(named: .darkAqua)
        let inner = Self.width - Self.inset * 2
        func label(_ string: String, _ font: NSFont, _ color: NSColor) -> NSTextField {
            let label = NSTextField(wrappingLabelWithString: string)
            label.font = font
            label.textColor = color
            label.isSelectable = false
            label.preferredMaxLayoutWidth = inner
            return label
        }
        let body = NSFont.systemFont(ofSize: 13)
        var rows: [NSView] = [label(content.title, .systemFont(ofSize: 14, weight: .semibold), .labelColor),
                              label(content.text, body, .labelColor)]
        if !content.names.isEmpty { rows.append(label(content.names.map { "• " + $0 }.joined(separator: "\n"), body, .labelColor)) }
        if let warning = content.warning { rows.append(label(warning, .systemFont(ofSize: 12), .systemOrange)) }
        let stack = NSStackView(views: rows)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        if !content.buttons.isEmpty {
            let buttons = content.buttons.enumerated().map { index, title -> NSButton in
                let button = FirstClickButton(title: title, target: self, action: #selector(click(_:)))
                button.tag = index
                button.bezelStyle = .rounded
                if index == 1 { button.bezelColor = .systemBlue }
                return button
            }
            let row = NSStackView(views: [NSView()] + buttons)
            row.spacing = 8
            stack.addArrangedSubview(row)
            row.widthAnchor.constraint(equalToConstant: inner).isActive = true
        }
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.inset),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: Self.inset),
            stack.widthAnchor.constraint(equalToConstant: inner),
        ])
        layoutSubtreeIfNeeded()
        setFrameSize(NSSize(width: Self.width, height: ceil(stack.fittingSize.height) + Self.inset * 2))
        layoutSubtreeIfNeeded()
    }

    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 12, yRadius: 12)
        NSColor(srgbRed: 0.17, green: 0.17, blue: 0.18, alpha: 1).setFill()
        shape.fill()
        NSColor(white: 1, alpha: 0.18).setStroke()
        shape.stroke()
    }

    @objc private func click(_ sender: NSButton) { pressed(sender.tag) }
}
