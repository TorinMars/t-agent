import AppKit

/// The capsule under the caret while voice input runs, and for what it has to say.
final class VoiceCapsule {
    private lazy var view = VoiceCapsuleView()
    private lazy var window: NSPanel = {
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.contentView = view
        return panel
    }()
    private var line = NSRect.zero
    private var hiding: DispatchWorkItem?
    private(set) var isShown = false
    /// It appeared, changed or went.
    var onChange: () -> Void = {}

    /// Shown at the caret's line from now on.
    func open(at line: NSRect) {
        self.line = line
        view.level = 0
    }

    func listening(_ words: String) {
        present(.listening(words: words, hint: NSLocalizedString("release to insert · Esc cancels", comment: "voice")))
    }

    func waiting(_ words: String) {
        present(.listening(words: words, hint: NSLocalizedString("Waiting for the last words…", comment: "voice")))
    }

    func say(_ message: String) {
        present(.message(message))
        let work = DispatchWorkItem { [weak self] in self?.hide() }
        hiding = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: work)
    }

    func level(_ level: CGFloat) {
        view.level = level
        view.needsDisplay = true
    }

    func hide() {
        hiding?.cancel()
        hiding = nil
        window.orderOut(nil)
        isShown = false
        onChange()
    }

    private func present(_ content: VoiceCapsuleView.Content) {
        hiding?.cancel()
        hiding = nil
        view.content = content
        let size = view.fittingSize
        let screen = NSScreen.screens.first { $0.frame.contains(line.origin) } ?? NSScreen.main
        window.setFrame(NSRect(origin: CandidatePanel.origin(for: size, at: line, within: screen?.visibleFrame), size: size), display: true)
        view.needsDisplay = true
        window.orderFrontRegardless()
        window.invalidateShadow()
        isShown = true
        onChange()
    }
}

/// Ten level bars, the words so far and a hint; or one message.
final class VoiceCapsuleView: NSView {
    enum Content {
        case listening(words: String, hint: String)
        case message(String)
    }

    var content = Content.message("")
    var level: CGFloat = 0

    private static let height: CGFloat = 34
    private static let padding: CGFloat = 14
    private static let bars = 10
    private static let barsWidth: CGFloat = 10 * 3 + 9 * 2
    private static let longestWords: CGFloat = 340
    private static let accent = NSColor(srgbRed: 0.04, green: 0.52, blue: 1, alpha: 1)

    private var words: NSAttributedString {
        let font = NSFont.systemFont(ofSize: 14)
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingHead
        var attributes: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: style,
                                                         .foregroundColor: NSColor(white: 0.93, alpha: 1)]
        switch content {
        case .listening(let words, _):
            if words.isEmpty { attributes[.foregroundColor] = NSColor(white: 0.6, alpha: 1) }
            return NSAttributedString(string: words.isEmpty ? NSLocalizedString("Listening…", comment: "voice") : words, attributes: attributes)
        case .message(let message):
            attributes[.foregroundColor] = NSColor(srgbRed: 1, green: 0.8, blue: 0.5, alpha: 1)
            attributes[.font] = NSFont.systemFont(ofSize: 12)
            return NSAttributedString(string: message, attributes: attributes)
        }
    }

    private var hint: NSAttributedString? {
        guard case .listening(_, let hint) = content else { return nil }
        return NSAttributedString(string: hint, attributes: [.font: NSFont.systemFont(ofSize: 11),
                                                             .foregroundColor: NSColor(white: 0.6, alpha: 1)])
    }

    private var wordsWidth: CGFloat {
        let natural = ceil(words.size().width) + 2
        if case .message = content { return min(natural, 560) }
        return min(natural, Self.longestWords)
    }

    override var fittingSize: NSSize {
        var width = Self.padding * 2 + wordsWidth
        if let hint { width += Self.barsWidth + 10 + 10 + ceil(hint.size().width) }
        return NSSize(width: width, height: Self.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 17, yRadius: 17)
        NSColor(srgbRed: 0.17, green: 0.17, blue: 0.18, alpha: 1).setFill()
        shape.fill()
        NSColor(white: 1, alpha: 0.18).setStroke()
        shape.stroke()

        var x = Self.padding
        if hint != nil {
            Self.accent.setFill()
            for index in 0..<Self.bars {
                // The middle bars move the most.
                let weight = 1 - abs(CGFloat(index) - 4.5) / 6
                let height = 3 + 15 * min(1, level) * weight
                NSBezierPath(roundedRect: NSRect(x: x, y: bounds.midY - height / 2, width: 3, height: height), xRadius: 1.5, yRadius: 1.5).fill()
                x += 5
            }
            x += 8
        }
        let text = words
        let height = ceil(text.size().height)
        text.draw(with: NSRect(x: x, y: bounds.midY - height / 2, width: wordsWidth, height: height),
                  options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        if let hint {
            let size = hint.size()
            hint.draw(at: NSPoint(x: x + wordsWidth + 10, y: bounds.midY - size.height / 2))
        }
    }
}
