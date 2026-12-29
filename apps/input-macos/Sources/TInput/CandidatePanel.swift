import AppKit
import TInputKit

/// The candidate window: one dark row under the composing text.
final class CandidatePanel {
    private lazy var view = CandidateView()
    private lazy var window: NSPanel = {
        let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.contentView = view
        return panel
    }()
    private var isShown = false

    /// `line` is the rectangle of the composing line, in screen coordinates.
    func show(_ composition: Composition, at line: NSRect, owner: TInputController) {
        view.composition = composition
        view.onSelect = { [weak owner] in owner?.selectCandidate(at: $0) }
        view.onPage = { [weak owner] in owner?.changePage(backward: $0) }
        let size = view.fittingSize
        let screen = NSScreen.screens.first { $0.frame.contains(line.origin) } ?? NSScreen.main
        window.setFrame(NSRect(origin: Self.origin(for: size, at: line, within: screen?.visibleFrame), size: size), display: true)
        view.needsDisplay = true
        window.orderFrontRegardless()
        window.invalidateShadow()
        isShown = true
    }

    /// Below the line, above it where there is no room, and never off the side of the screen.
    static func origin(for size: NSSize, at line: NSRect, within screen: NSRect?) -> NSPoint {
        var origin = NSPoint(x: line.minX, y: line.minY - size.height - 4)
        guard let screen else { return origin }
        if origin.y < screen.minY { origin.y = line.maxY + 4 }
        origin.x = max(screen.minX, min(origin.x, screen.maxX - size.width))
        return origin
    }

    func hide() {
        guard isShown else { return }
        isShown = false
        window.orderOut(nil)
    }
}

/// Draws the candidates of one page with their numbers, and the page arrows.
final class CandidateView: NSView {
    var composition = Composition(preedit: "", cursor: 0, candidates: [])
    var onSelect: (Int) -> Void = { _ in }
    var onPage: (Bool) -> Void = { _ in }

    private static let height: CGFloat = 34
    private static let inset: CGFloat = 4
    private static let padding: CGFloat = 9
    private static let gap: CGFloat = 4
    private static let arrowWidth: CGFloat = 20

    private struct Item {
        let number: NSAttributedString
        let text: NSAttributedString
        let comment: NSAttributedString
        let frame: NSRect
    }

    private func items() -> [Item] {
        var x = Self.inset
        return composition.candidates.enumerated().map { index, candidate in
            let lit = index == composition.highlighted
            let strong = lit ? NSColor.white : NSColor(white: 0.93, alpha: 1)
            let dim = lit ? NSColor(white: 1, alpha: 0.75) : NSColor(white: 0.6, alpha: 1)
            let small: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 11), .foregroundColor: dim]
            let number = NSAttributedString(string: "\(index + 1)", attributes: small)
            let text = NSAttributedString(string: candidate.text,
                                          attributes: [.font: NSFont.systemFont(ofSize: 16), .foregroundColor: strong])
            let comment = NSAttributedString(string: candidate.comment, attributes: small)
            var width = Self.padding * 2 + number.size().width + Self.gap + text.size().width
            if comment.length > 0 { width += Self.gap + comment.size().width }
            let frame = NSRect(x: x, y: Self.inset, width: ceil(width), height: Self.height - Self.inset * 2)
            x = frame.maxX + 2
            return Item(number: number, text: text, comment: comment, frame: frame)
        }
    }

    private func arrowFrames(after items: [Item]) -> (previous: NSRect, next: NSRect) {
        let x = (items.last?.frame.maxX ?? Self.inset) + 8
        let previous = NSRect(x: x, y: Self.inset, width: Self.arrowWidth, height: Self.height - Self.inset * 2)
        return (previous, previous.offsetBy(dx: Self.arrowWidth, dy: 0))
    }

    override var fittingSize: NSSize {
        NSSize(width: arrowFrames(after: items()).next.maxX + Self.inset, height: Self.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let background = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 8, yRadius: 8)
        NSColor(srgbRed: 0.17, green: 0.17, blue: 0.18, alpha: 1).setFill()
        background.fill()
        NSColor(white: 1, alpha: 0.18).setStroke()
        background.stroke()

        let items = items()
        for (index, item) in items.enumerated() {
            if index == composition.highlighted {
                NSColor(srgbRed: 0.04, green: 0.52, blue: 1, alpha: 1).setFill()
                NSBezierPath(roundedRect: item.frame, xRadius: 5, yRadius: 5).fill()
            }
            var x = item.frame.minX + Self.padding
            for (part, raise) in [(item.number, -1.0), (item.text, 0.0), (item.comment, -1.0)] where part.length > 0 {
                let size = part.size()
                part.draw(at: NSPoint(x: x, y: item.frame.midY - size.height / 2 + raise))
                x += size.width + Self.gap
            }
        }

        let arrows = arrowFrames(after: items)
        NSColor(white: 1, alpha: 0.15).setFill()
        NSRect(x: arrows.previous.minX - 4, y: 7, width: 1, height: bounds.height - 14).fill()
        for (symbol, frame, usable) in [("‹", arrows.previous, composition.page > 0), ("›", arrows.next, !composition.isLastPage)] {
            let text = NSAttributedString(string: symbol, attributes: [
                .font: NSFont.systemFont(ofSize: 14),
                .foregroundColor: NSColor(white: usable ? 0.85 : 0.4, alpha: 1),
            ])
            let size = text.size()
            text.draw(at: NSPoint(x: frame.midX - size.width / 2, y: frame.midY - size.height / 2))
        }
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseUp(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let items = items()
        if let index = items.firstIndex(where: { $0.frame.contains(point) }) { return onSelect(index) }
        let arrows = arrowFrames(after: items)
        if arrows.previous.contains(point) && composition.page > 0 { onPage(true) }
        if arrows.next.contains(point) && !composition.isLastPage { onPage(false) }
    }
}
