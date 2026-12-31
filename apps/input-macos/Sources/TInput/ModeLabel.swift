import AppKit
import Carbon.HIToolbox
import InputMethodKit
import TInputKit

/// The small label under the text cursor that says the input language, shown as long as a field is typed in. It takes no
/// focus and no click. Only rectangles and the selected range are asked of the app, never text.
final class ModeLabel {
    private let looks = ModeLabelLook()
    private let modes: ModeState
    private weak var controller: TInputController?
    private lazy var view = ModeLabelView()
    private lazy var window: NSPanel = {
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.canHide = false
        panel.ignoresMouseEvents = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.animationBehavior = .none
        panel.contentView = view
        return panel
    }()
    private var isShown = false
    /// The next look, and the watch on the mouse. Neither exists while no field is active.
    private var timer: Timer?
    private var monitor: Any?

    init(modes: ModeState) {
        self.modes = modes
    }

    private static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// The field was activated, or the controller got an event.
    func used(_ controller: TInputController) {
        self.controller = controller
        let new = looks.rules.used(field: ObjectIdentifier(controller).hashValue, at: Self.now)
        watchMouse()
        // A new field waits for its cursor, also when a change of mode asked for a look at once.
        if new { timer?.invalidate() }
        next(in: new ? ModeLabelRules.settle : ModeLabelRules.follow)
    }

    func left(_ controller: TInputController) {
        looks.rules.left(field: ObjectIdentifier(controller).hashValue, at: Self.now)
        if looks.rules.leaving { next(in: ModeLabelRules.leaveDelay) }
    }

    /// Another input source is selected.
    func deselected() { stop() }

    /// The mode, the composing or voice input changed: what is not allowed now goes at once, the rest follows in a moment.
    func refresh(after delay: TimeInterval = ModeLabelRules.follow) {
        guard looks.rules.active else { return }
        if !allowed { hide() }
        next(in: delay)
    }

    private var allowed: Bool {
        looks.rules.visible(secure: IsSecureEventInputEnabled(), composing: controller?.composing ?? false,
                            voice: AppContext.shared.voice.showing)
    }

    /// A look that is already due sooner stays, so that a held key does not put it off for ever.
    private func next(in delay: TimeInterval) {
        if let timer, timer.isValid, timer.fireDate.timeIntervalSinceNow <= delay { return }
        timer?.invalidate()
        let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in self?.look() }
        // Also while a menu is open.
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func look() {
        timer = nil
        looks.rules.expire(at: Self.now)
        guard looks.rules.active, let controller, let client = controller.client() as IMKTextInput? else { return stop() }
        var placed = ModeLabelPlacement.skipped
        if !allowed {
            hide()
        } else if !looks.rules.leaving {
            placed = place(client)
        }
        // The field may have gone while the app was asked.
        guard looks.rules.active else { return }
        let interval = looks.rules.interval(at: Self.now)
        // A dropped answer is asked for again soon.
        next(in: placed == .stale ? min(ModeLabelRules.settle, interval) : interval)
    }

    /// The calls into the app run the run loop: keys, a leave or another look can arrive before one of them returns.
    private func place(_ client: IMKTextInput) -> ModeLabelPlacement {
        let screens = NSScreen.screens
        let placed = looks.look([
            {
                var line = NSRect.zero
                client.attributes(forCharacterIndex: 0, lineHeightRectangle: &line)
                return line
            },
            {
                let selected = client.selectedRange()
                guard selected.location != NSNotFound else { return .zero }
                var actual = NSRange(location: NSNotFound, length: 0)
                return client.firstRect(forCharacterRange: NSRange(location: selected.location, length: 0), actualRange: &actual)
            },
        ], hasInsertionPoint: { client.selectedRange().location != NSNotFound }, screens: screens.map(\.frame),
           allowed: { self.allowed }, now: { Self.now })
        switch placed {
        case .show(let line): show(at: line, screens: screens)
        case .hide: hide()
        case .stale: if !allowed { hide() }
        case .skipped: break
        }
        return placed
    }

    private func show(at line: NSRect, screens: [NSScreen]) {
        view.label = Self.label(modes.mode)
        let size = view.fittingSize
        let point = NSPoint(x: line.minX, y: line.midY)
        let screen = screens.first { $0.frame.insetBy(dx: -1, dy: -1).contains(point) } ?? NSScreen.main
        let origin = CandidatePanel.origin(for: size, at: line, within: screen?.visibleFrame)
        let frame = NSRect(origin: origin, size: size)
        if view.label != view.drawn { view.needsDisplay = true }
        if isShown && window.frame == frame { return }
        window.setFrame(frame, display: true)
        window.orderFrontRegardless()
        window.invalidateShadow()
        isShown = true
    }

    private func hide() {
        guard isShown else { return }
        isShown = false
        window.orderOut(nil)
    }

    private func stop() {
        looks.rules.end()
        timer?.invalidate()
        timer = nil
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        hide()
    }

    /// The input method is not told when a click or a scroll moves the cursor. Mouse events only, which need no permission.
    private func watchMouse() {
        guard monitor == nil else { return }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]) { [weak self] event in
            guard let self else { return }
            if event.type == .scrollWheel {
                self.looks.rules.scrolled(at: Self.now)
            } else {
                self.looks.rules.clicked(at: Self.now)
            }
            self.next(in: ModeLabelRules.follow)
        }
    }

    static func label(_ mode: InputMode) -> String { mode == .chinese ? "\u{4E2D}" : "A" }
}

/// One character in the look of the candidate window.
final class ModeLabelView: NSView {
    var label = ""
    /// What is on screen.
    private(set) var drawn = ""

    private static let height: CGFloat = 19
    private static let padding: CGFloat = 4

    private var text: NSAttributedString {
        NSAttributedString(string: label, attributes: [.font: NSFont.systemFont(ofSize: 11.5, weight: .medium),
                                                       .foregroundColor: NSColor(white: 0.93, alpha: 1)])
    }

    override var fittingSize: NSSize {
        NSSize(width: max(Self.height + 1, ceil(text.size().width) + Self.padding * 2), height: Self.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 5, yRadius: 5)
        NSColor(srgbRed: 0.17, green: 0.17, blue: 0.18, alpha: 0.86).setFill()
        shape.fill()
        NSColor(white: 1, alpha: 0.18).setStroke()
        shape.stroke()
        let text = text
        let size = text.size()
        text.draw(at: NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2))
        drawn = label
    }
}
