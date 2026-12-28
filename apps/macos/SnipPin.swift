// T-Agent.app: a pinned picture: a borderless floating window on all Spaces that shows it. Drag to move, scroll to zoom around the
// pointer, Cmd+scroll for opacity, double click or Esc to close, T for text selection, a right click for the menu. The view works
// without a window (--snip-preview); the zoom and opacity rules are the pure functions of SnipGeometry.swift. See main.swift.
import AppKit

// MARK: - What a pin asks for

struct SnipPinActions {
    var copy: (SnipImage) -> Void = { _ in }
    var save: (SnipImage) -> Void = { _ in }
    var copyText: (String) -> Void = { _ in }
    var close: (SnipPinView) -> Void = { _ in }
    var closeAll: () -> Void = {}
}

// MARK: - View

final class SnipPinView: NSView {
    let image: SnipImage
    var actions = SnipPinActions()
    var recogniser: SnipRecogniser = snipBackgroundRecogniser()
    var systemText = true
    private(set) var zoom: CGFloat = 1
    private(set) var opacity: CGFloat = 1
    private(set) var badge: String? { didSet { needsDisplay = true } }
    private(set) var textView: SnipTextView?
    private var badgeTimer: Timer?
    var focused = false { didSet { needsDisplay = true } }

    init(image: SnipImage, zoom: CGFloat = 1) {
        self.image = image
        self.zoom = min(max(zoom, snipZoomRange.lowerBound), snipZoomRange.upperBound)
        super.init(frame: .zero)
        setFrameSize(shownSize)
        appearance = NSAppearance(named: .darkAqua)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    var shownSize: CGSize {
        let size = image.pointSize
        return CGSize(width: max(1, (size.width * zoom).rounded()), height: max(1, (size.height * zoom).rounded()))
    }

    private func show(_ text: String) {
        badge = text
        badgeTimer?.invalidate()
        if window != nil {
            badgeTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: false) { [weak self] _ in self?.badge = nil }
        }
    }

    /// Sets the zoom; the window keeps the point under `anchor` (screen coordinates) where it is.
    func setZoom(_ value: CGFloat, anchor: CGPoint? = nil) {
        zoom = min(max(value, snipZoomRange.lowerBound), snipZoomRange.upperBound)
        if let window = window {
            let frame = window.frame
            window.setFrame(snipZoomedFrame(frame, size: shownSize, anchor: anchor ?? CGPoint(x: frame.midX, y: frame.midY)), display: true)
        }
        setFrameSize(shownSize)
        show("\(Int((zoom * 100).rounded()))%")
    }

    func setOpacity(_ value: CGFloat) {
        opacity = min(max(value, snipOpacityRange.lowerBound), snipOpacityRange.upperBound)
        window?.alphaValue = opacity
        show("Opacity \(Int((opacity * 100).rounded()))%")
    }

    override func scrollWheel(with event: NSEvent) {
        let amount = event.scrollingDeltaY
        if event.modifierFlags.contains(.command) {
            setOpacity(snipOpacity(opacity, scroll: amount, precise: event.hasPreciseScrollingDeltas))
        } else {
            let next = snipZoom(zoom, scroll: amount, precise: event.hasPreciseScrollingDeltas)
            if next != zoom { setZoom(next, anchor: NSEvent.mouseLocation) }
        }
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeKey()
        window?.makeFirstResponder(self)
        if event.clickCount == 2 { actions.close(self) } else { window?.performDrag(with: event) }
    }

    // MARK: Text

    func toggleText() {
        if let view = textView {
            view.removeFromSuperview()
            textView = nil
            badge = nil
            window?.makeFirstResponder(self)
            return
        }
        let view = SnipTextView(frame: bounds)
        view.autoresizingMask = [.width, .height]
        addSubview(view)
        textView = view
        view.onStatus = { [weak self] status in self?.show(status.label) }
        view.start(image: image.cg, system: systemText, recogniser: recogniser)
    }

    private func copyAllText() {
        if let view = textView, !view.allText.isEmpty {
            actions.copyText(view.allText)
            return
        }
        recogniser(image.cg) { [weak self] lines in
            guard let self = self else { return }
            guard let found = lines, !found.isEmpty else {
                self.show(SnipTextStatus.found(0).label)
                return
            }
            self.actions.copyText(snipText(found))
            self.show("Text copied")
        }
    }

    // MARK: Keys and menu

    private func key(_ event: NSEvent) -> Bool {
        let command = event.modifierFlags.contains(.command)
        let letter = (event.charactersIgnoringModifiers ?? "").lowercased()
        if command && letter == "c" {
            if let text = textView {
                if let chosen = text.chosenText {
                    actions.copyText(chosen)
                } else if let responder = window?.firstResponder, responder !== self,
                          responder.tryToPerform(#selector(NSText.copy(_:)), with: nil) {
                    return true
                } else {
                    actions.copyText(text.allText)
                }
            } else {
                actions.copy(image)
            }
        } else if command && letter == "s" {
            actions.save(image)
        } else if !command && letter == "t" {
            toggleText()
        } else if event.keyCode == 53 {
            if textView != nil { toggleText() } else { actions.close(self) }
        } else {
            return false
        }
        return true
    }

    override func keyDown(with event: NSEvent) {
        if !key(event) { super.keyDown(with: event) }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if window?.isKeyWindow == true && event.modifierFlags.contains(.command) && key(event) { return true }
        return super.performKeyEquivalent(with: event)
    }

    /// The right-click menu.
    func contextMenu() -> NSMenu {
        let menu = NSMenu()
        func item(_ title: String, _ action: Selector) {
            let made = NSMenuItem(title: title, action: action, keyEquivalent: "")
            made.target = self
            menu.addItem(made)
        }
        item("Copy", #selector(copyPicture))
        item("Save\u{2026}", #selector(savePicture))
        item(textView == nil ? "Select Text" : "Stop Selecting Text", #selector(selectText))
        item("Copy All Text", #selector(copyText))
        menu.addItem(.separator())
        item("Actual Size", #selector(actualSize))
        item("Close", #selector(closePin))
        item("Close All", #selector(closeAll))
        return menu
    }

    override func menu(for event: NSEvent) -> NSMenu? { contextMenu() }

    @objc func copyPicture() { actions.copy(image) }
    @objc func savePicture() { actions.save(image) }
    @objc func selectText() { toggleText() }
    @objc func copyText() { copyAllText() }
    @objc func actualSize() {
        setZoom(1)
        setOpacity(1)
        show("100%")
    }
    @objc func closePin() { actions.close(self) }
    @objc func closeAll() { actions.closeAll() }

    // MARK: Drawing

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.interpolationQuality = .high
        snipDraw(image.cg, in: bounds, context: context)
        context.setStrokeColor((focused ? snipAccent : NSColor(white: 0.55, alpha: 0.8)).cgColor)
        context.setLineWidth(focused ? 2 : 1)
        context.stroke(bounds.insetBy(dx: focused ? 1 : 0.5, dy: focused ? 1 : 0.5))
        if let text = badge {
            let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .medium),
                                                             .foregroundColor: NSColor.white]
            let size = (text as NSString).size(withAttributes: attributes)
            let box = NSRect(x: 8, y: 8, width: size.width.rounded(.up) + 12, height: 20)
            NSColor(white: 0.1, alpha: 0.85).setFill()
            NSBezierPath(roundedRect: box, xRadius: 4, yRadius: 4).fill()
            (text as NSString).draw(at: NSPoint(x: box.minX + 6, y: box.minY + 3), withAttributes: attributes)
        }
    }
}
