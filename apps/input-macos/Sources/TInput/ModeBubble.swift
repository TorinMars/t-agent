import AppKit
import Carbon.HIToolbox
import InputMethodKit
import TInputKit

/// The mark of the mode under the text cursor, shown briefly after a switch and on entering a field. It takes no focus and no
/// click. Only the cursor's rectangle is read from the app, never its text.
final class ModeBubble {
    private var rules = ModeBubbleRules()
    private let modes: ModeState
    private weak var controller: TInputController?
    private lazy var view = ModeBubbleView()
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
    private var showing: DispatchWorkItem?
    private var hiding: DispatchWorkItem?
    private var isShown = false
    /// The field the mark on screen stands in, and when it is due to go.
    private weak var shownIn: TInputController?
    private var endsAt: TimeInterval = 0
    /// Counts the showings, so that the end of an earlier fade does not close a newer mark.
    private var generation = 0

    private static let fade = 0.15
    /// An app has placed its cursor a moment after it says a field is active.
    private static let settle = 0.08

    init(modes: ModeState) {
        self.modes = modes
    }

    static func label(_ mode: InputMode) -> String {
        mode == .chinese ? NSLocalizedString("Chinese mode mark", comment: "mode under the cursor")
                         : NSLocalizedString("English mode mark", comment: "mode under the cursor")
    }

    func activated(_ controller: TInputController) {
        self.controller = controller
        let app = (controller.client() as IMKTextInput?)?.bundleIdentifier() ?? ""
        switch rules.activated(field: ObjectIdentifier(controller).hashValue, app: app, at: Self.now) {
        case .show:
            hide()
            later(Self.settle)
        case .keep:
            // Another field of the app: the mark stands at the wrong place. The same one: the pending end of the leave is taken
            // back, and the mark goes when it was due.
            guard isShown else { return }
            if shownIn === controller { end(after: max(0, endsAt - Self.now)) } else { hide() }
        }
    }

    func deactivated(_ controller: TInputController) {
        guard rules.deactivated(field: ObjectIdentifier(controller).hashValue, at: Self.now) else { return }
        // A mark not yet shown waits for the field to come back within the same delay.
        end(after: ModeBubbleRules.leaveDelay)
    }

    /// After the event that switched is dealt with, so that the cursor is past what was inserted.
    func modeChanged() {
        guard rules.modeChanged(at: Self.now) else { return }
        later(0)
    }

    /// Composing, the candidate window or voice input begins.
    func hide() {
        showing?.cancel()
        hiding?.cancel()
        generation += 1
        guard isShown else { return }
        isShown = false
        window.orderOut(nil)
    }

    private static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    private func later(_ delay: TimeInterval) {
        showing?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.present() }
        showing = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func present() {
        guard rules.hasField, let controller, let client = controller.client() as IMKTextInput?,
              ModeBubbleRules.allowed(secure: IsSecureEventInputEnabled(), composing: controller.composing,
                                      voice: AppContext.shared.voice.running) else { return hide() }
        var line = NSRect.zero
        client.attributes(forCharacterIndex: 0, lineHeightRectangle: &line)
        guard ModeBubbleRules.usable(line: line, screens: NSScreen.screens.map(\.frame)) else { return hide() }
        view.label = Self.label(modes.mode)
        let size = view.fittingSize
        let screen = NSScreen.screens.first { $0.frame.insetBy(dx: -1, dy: -1).contains(NSPoint(x: line.minX, y: line.midY)) }
        window.setFrame(NSRect(origin: CandidatePanel.origin(for: size, at: line, within: screen?.visibleFrame), size: size), display: true)
        view.needsDisplay = true
        generation += 1
        if !isShown { window.alphaValue = 0 }
        isShown = true
        shownIn = controller
        endsAt = Self.now + ModeBubbleRules.shownFor
        window.orderFrontRegardless()
        window.invalidateShadow()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = Self.fade
            window.animator().alphaValue = 1
        }
        end(after: ModeBubbleRules.shownFor)
    }

    private func end(after delay: TimeInterval) {
        hiding?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.fadeOut() }
        hiding = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func fadeOut() {
        // A field left for good: nothing that still waits is shown.
        if !rules.hasField { showing?.cancel() }
        guard isShown else { return }
        let ending = generation
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = Self.fade
            window.animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            guard let self, self.generation == ending else { return }
            self.isShown = false
            self.window.orderOut(nil)
        })
    }
}

/// One character in the look of the candidate window.
final class ModeBubbleView: NSView {
    var label = ""

    private static let height: CGFloat = 24
    private static let padding: CGFloat = 7

    private var text: NSAttributedString {
        NSAttributedString(string: label, attributes: [.font: NSFont.systemFont(ofSize: 14, weight: .medium),
                                                       .foregroundColor: NSColor(white: 0.93, alpha: 1)])
    }

    override var fittingSize: NSSize {
        NSSize(width: max(Self.height + 2, ceil(text.size().width) + Self.padding * 2), height: Self.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 8, yRadius: 8)
        NSColor(srgbRed: 0.17, green: 0.17, blue: 0.18, alpha: 1).setFill()
        shape.fill()
        NSColor(white: 1, alpha: 0.18).setStroke()
        shape.stroke()
        let text = text
        let size = text.size()
        text.draw(at: NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2))
    }
}
