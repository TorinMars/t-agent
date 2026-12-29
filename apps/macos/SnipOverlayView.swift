// T-Agent.app: the capture overlay of one display: the frozen picture, dimmed, with the window under the pointer or the dragged
// region, the magnifier, the size badge, the selection's handles, the drawings, the toolbar and the text mode. The geometry, keys and
// drawing are the pure functions of the other Snip files; this view only turns events into them and draws. It works without a window
// (--snip-preview). See main.swift.
import AppKit

// MARK: - Bars

private let snipBarColor = NSColor(srgbRed: 0.13, green: 0.13, blue: 0.14, alpha: 0.97)
let snipAccent = NSColor(srgbRed: 0.13, green: 0.59, blue: 0.95, alpha: 1)

/// A button of the toolbar: a symbol or a swatch, highlighted while chosen; `filled` is the one coloured button.
final class SnipButton: NSButton {
    var chosen = false { didSet { needsDisplay = true } }
    var filled = false
    var swatch: NSColor?
    var dot: CGFloat?
    var symbol: NSImage?
    var run: () -> Void = {}

    convenience init(label: String, symbolName: String?, fallback: String, run: @escaping () -> Void) {
        self.init(frame: NSRect(x: 0, y: 0, width: 28, height: 28))
        isBordered = false
        title = ""
        toolTip = label
        setAccessibilityLabel(label)
        self.run = run
        target = self
        action = #selector(pressed)
        if let name = symbolName {
            let configuration = NSImage.SymbolConfiguration(pointSize: 14, weight: .medium)
            symbol = NSImage(systemSymbolName: name, accessibilityDescription: label)?.withSymbolConfiguration(configuration)
            if symbol == nil { title = fallback }
        }
    }

    @objc func pressed() { run() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        if filled || chosen {
            (filled ? snipAccent : NSColor(white: 1, alpha: 0.2)).setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 4, yRadius: 4).fill()
        }
        let ink = NSColor(white: 1, alpha: isEnabled ? 0.92 : 0.3)
        if let color = swatch {
            let circle = NSBezierPath(ovalIn: bounds.insetBy(dx: 6, dy: 6))
            color.setFill()
            circle.fill()
            NSColor(white: 1, alpha: chosen ? 1 : 0.45).setStroke()
            circle.lineWidth = chosen ? 2 : 1
            circle.stroke()
        } else if let size = dot {
            ink.setFill()
            NSBezierPath(ovalIn: NSRect(x: bounds.midX - size / 2, y: bounds.midY - size / 2, width: size, height: size)).fill()
        } else if let image = symbol {
            let tinted = NSImage(size: image.size, flipped: false) { rect in
                image.draw(in: rect)
                ink.set()
                rect.fill(using: .sourceAtop)
                return true
            }
            let size = image.size
            tinted.draw(in: NSRect(x: (bounds.midX - size.width / 2).rounded(), y: (bounds.midY - size.height / 2).rounded(),
                                   width: size.width, height: size.height), from: .zero, operation: .sourceOver, fraction: 1,
                        respectFlipped: true, hints: nil)
        } else {
            let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: ink]
            let size = (title as NSString).size(withAttributes: attributes)
            (title as NSString).draw(at: NSPoint(x: (bounds.midX - size.width / 2).rounded(), y: (bounds.midY - size.height / 2).rounded()),
                                     withAttributes: attributes)
        }
    }
}

/// A dark rounded row of buttons; nil in the list is a separator.
final class SnipBar: NSView {
    override var isFlipped: Bool { true }
    private var separators: [CGFloat] = []

    func fill(_ views: [NSView?]) {
        subviews.forEach { $0.removeFromSuperview() }
        separators = []
        var x: CGFloat = 4
        for view in views {
            guard let view = view else {
                separators.append(x + 4)
                x += 9
                continue
            }
            view.setFrameOrigin(NSPoint(x: x, y: 4))
            addSubview(view)
            x += view.frame.width
        }
        setFrameSize(NSSize(width: x + 4, height: 36))
    }

    override func mouseDown(with event: NSEvent) {}

    override func draw(_ dirtyRect: NSRect) {
        snipBarColor.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 8, yRadius: 8).fill()
        NSColor(white: 1, alpha: 0.16).setFill()
        separators.forEach { NSRect(x: $0, y: 8, width: 1, height: bounds.height - 16).fill() }
    }
}

/// A line of text in a bar.
final class SnipLabel: NSView {
    var text = "" { didSet { needsDisplay = true } }
    override var isFlipped: Bool { true }
    static let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor(white: 1, alpha: 0.92)]

    override func draw(_ dirtyRect: NSRect) {
        (text as NSString).draw(at: NSPoint(x: 8, y: 6), withAttributes: SnipLabel.attributes)
    }
}

/// The system has public diagonal resize cursors from macOS 15; before that the crosshair stays.
private func snipDiagonalCursor(falling: Bool) -> NSCursor {
    #if compiler(>=6.0)
    if #available(macOS 15.0, *) { return NSCursor.frameResize(position: falling ? .topLeft : .topRight, directions: .all) }
    #endif
    return .crosshair
}

private func snipSystemCursor(_ cursor: SnipCursor) -> NSCursor {
    switch cursor {
    case .crosshair: return .crosshair
    case .openHand: return .openHand
    case .closedHand: return .closedHand
    case .resizeLeftRight: return .resizeLeftRight
    case .resizeUpDown: return .resizeUpDown
    case .resizeFalling: return snipDiagonalCursor(falling: true)
    case .resizeRising: return snipDiagonalCursor(falling: false)
    }
}

private func textButton(_ title: String, run: @escaping () -> Void) -> SnipButton {
    let button = SnipButton(label: title, symbolName: nil, fallback: title, run: run)
    button.title = title
    let width = (title as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 12)]).width
    button.setFrameSize(NSSize(width: width.rounded(.up) + 12, height: 28))
    return button
}

// MARK: - Overlay

final class SnipOverlayView: NSView, NSTextFieldDelegate {
    let shot: SnipShot
    /// The windows of this display, front to back, in the view's coordinates.
    let windows: [CGRect]
    var onFinish: (SnipFinish, SnipImage?, CGRect?) -> Void = { _, _, _ in }
    /// A drag started here: the other displays drop their selection.
    var onBegin: () -> Void = {}
    var copyText: (String) -> Void = { _ in }
    var recogniser: SnipRecogniser = snipBackgroundRecogniser()
    var systemText = true
    /// The pin shortcut in effect: it pins here too.
    var pinKey: SnipHotKey? = SnipPreset.standard.keys[1]

    private(set) var selection: CGRect?
    private(set) var tool: SnipTool?
    private(set) var colorIndex = 0
    private(set) var widthIndex = 1
    private(set) var document = SnipDocument()
    private(set) var textView: SnipTextView?
    private(set) var pointer: CGPoint?
    private(set) var toolbar = SnipBar()
    private(set) var options = SnipBar()
    private(set) var textBar = SnipBar()
    private let textLabel = SnipLabel()
    private(set) var editor: NSTextField?
    private var editorPoint = CGPoint.zero
    /// Where the click for the open text was.
    private var editorAnchor = CGPoint.zero
    private var draft: SnipShape?

    private enum Drag {
        case new(CGPoint)
        case move(CGPoint, CGRect)
        case resize(SnipHandle)
        case draw
    }
    private var drag: Drag?

    init(shot: SnipShot, windows: [CGRect]) {
        self.shot = shot
        self.windows = windows
        super.init(frame: NSRect(origin: .zero, size: shot.frame.size))
        appearance = NSAppearance(named: .darkAqua)
        [toolbar, options, textBar].forEach { bar in
            bar.isHidden = true
            addSubview(bar)
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    // MARK: State

    func select(_ rect: CGRect?) {
        selection = rect.map { $0.intersection(bounds) }
        refresh()
    }

    func use(_ newTool: SnipTool?) {
        commitEditor()
        tool = newTool
        refresh()
    }

    func paint(color: Int? = nil, width: Int? = nil) {
        colorIndex = color ?? colorIndex
        widthIndex = width ?? widthIndex
        editor?.textColor = snipColors[colorIndex].color
        editor?.font = textFont
        fitEditor()
        refresh()
    }

    func add(_ shape: SnipShape) {
        document.add(shape)
        refresh()
    }

    func point(at newPointer: CGPoint?) {
        pointer = newPointer
        needsDisplay = true
    }

    func reset() {
        endTextMode()
        cancelEditor()
        document = SnipDocument()
        tool = nil
        drag = nil
        select(nil)
    }

    /// The window under the pointer, else the whole display: what a click takes.
    var hovered: CGRect? {
        guard selection == nil, let pointer = pointer else { return nil }
        return snipWindow(at: pointer, in: windows) ?? bounds
    }

    // MARK: Toolbar

    private func buildBars() {
        var views: [NSView?] = SnipTool.allCases.map { entry -> NSView? in
            let button = SnipButton(label: entry.title, symbolName: entry.symbol, fallback: String(entry.title.prefix(2))) { [weak self] in
                self?.use(self?.tool == entry ? nil : entry)
            }
            button.chosen = tool == entry
            return button
        }
        func action(_ label: String, _ symbol: String, _ key: String, enabled: Bool = true, run: @escaping () -> Void) -> SnipButton {
            let button = SnipButton(label: "\(label) (\(key))", symbolName: symbol, fallback: String(label.prefix(2)), run: run)
            button.isEnabled = enabled
            return button
        }
        views.append(nil)
        views.append(action("Undo", "arrow.uturn.backward", "Cmd+Z", enabled: document.canUndo) { [weak self] in self?.perform(.undo) })
        views.append(action("Redo", "arrow.uturn.forward", "Shift+Cmd+Z", enabled: document.canRedo) { [weak self] in self?.perform(.redo) })
        views.append(nil)
        views.append(action("Recognise text", "text.viewfinder", "T") { [weak self] in self?.perform(.recognise) })
        views.append(action("Pin", "pin", pinKey.map { "P or \($0.label)" } ?? "P") { [weak self] in self?.perform(.pin) })
        views.append(action("Save", "square.and.arrow.down", "Cmd+S") { [weak self] in self?.perform(.save) })
        views.append(action("Close", "xmark", "Esc") { [weak self] in self?.onFinish(.cancel, nil, nil) })
        let copy = action("Copy", "doc.on.doc", "Enter") { [weak self] in self?.perform(.copy) }
        copy.filled = true
        views.append(copy)
        toolbar.fill(views)

        var row: [NSView?] = snipColors.indices.map { index -> NSView? in
            let button = SnipButton(label: snipColors[index].name, symbolName: nil, fallback: "") { [weak self] in self?.paint(color: index) }
            button.swatch = snipColors[index].color
            button.chosen = index == colorIndex
            return button
        }
        row.append(nil)
        for index in snipWidths.indices {
            let button = SnipButton(label: snipWidths[index].name, symbolName: nil, fallback: "") { [weak self] in self?.paint(width: index) }
            button.dot = [4, 7, 12][index]
            button.chosen = index == widthIndex
            row.append(button)
        }
        options.fill(row)
    }

    private func buildTextBar(_ status: SnipTextStatus) {
        textLabel.text = status.label
        let width = (status.label as NSString).size(withAttributes: SnipLabel.attributes).width
        textLabel.setFrameSize(NSSize(width: width.rounded(.up) + 16, height: 28))
        var views: [NSView?] = [textLabel]
        if case .found(let count) = status, count > 0 {
            views.append(textButton("Copy All") { [weak self] in
                guard let self = self, let text = self.textView?.allText else { return }
                self.copyText(text)
            })
        }
        let done = textButton("Done") { [weak self] in self?.endTextMode() }
        done.filled = true
        views.append(done)
        textBar.fill(views)
        placeBars()
    }

    private func placeBars() {
        guard let selection = selection, selection.width > 0, drag == nil || isDrawing else {
            [toolbar, options, textBar].forEach { $0.isHidden = true }
            return
        }
        if textView != nil {
            let place = snipToolbarPlacement(selection: selection, bounds: bounds, main: textBar.frame.size, options: nil)
            textBar.setFrameOrigin(place.main.origin)
            textBar.isHidden = false
            toolbar.isHidden = true
            options.isHidden = true
            return
        }
        let place = snipToolbarPlacement(selection: selection, bounds: bounds, main: toolbar.frame.size,
                                         options: tool == nil ? nil : options.frame.size)
        toolbar.setFrameOrigin(place.main.origin)
        toolbar.isHidden = false
        options.isHidden = place.options == nil
        if let second = place.options { options.setFrameOrigin(second.origin) }
        textBar.isHidden = true
    }

    private var isDrawing: Bool {
        if case .draw? = drag { return true }
        return false
    }

    private func refresh() {
        buildBars()
        placeBars()
        needsDisplay = true
    }

    // MARK: Actions

    /// The finished picture of the selection and where it is on the screen.
    func output() -> (image: SnipImage, frame: CGRect)? {
        guard let selection = selection, let image = snipRender(base: shot.image, selection: selection, shapes: document.shapes) else { return nil }
        return (image, snipScreenFrame(selection, display: shot.frame))
    }

    func perform(_ key: SnipKey) {
        switch key {
        case .cancel:
            if editor != nil { cancelEditor() } else if textView != nil { endTextMode() } else if tool != nil { use(nil) }
            else { onFinish(.cancel, nil, nil) }
        case .copy:
            if let text = textView {
                copyText(text.chosenText ?? text.allText)
            } else {
                finish(.copy)
            }
        case .save: finish(.save)
        case .pin: finish(.pin)
        case .recognise: textView == nil ? beginTextMode() : endTextMode()
        case .undo:
            document.undo()
            refresh()
        case .redo:
            document.redo()
            refresh()
        case .copyColor:
            if let color = colorUnderPointer() { copyText(color) }
        case .nudge(let dx, let dy):
            if let rect = selection, textView == nil { select(snipMove(rect, dx: dx, dy: dy, in: bounds)) }
        }
    }

    private func finish(_ kind: SnipFinish) {
        commitEditor()
        guard let result = output() else { return }
        onFinish(kind, result.image, result.frame)
    }

    func beginTextMode() {
        commitEditor()
        guard let selection = selection, textView == nil,
              let image = snipRender(base: shot.image, selection: selection, shapes: []) else { return }
        tool = nil
        let view = SnipTextView(frame: selection)
        textView = view
        addSubview(view, positioned: .below, relativeTo: toolbar)
        view.onStatus = { [weak self] status in self?.buildTextBar(status) }
        refresh()
        view.start(image: image.cg, system: systemText, recogniser: recogniser)
    }

    func endTextMode() {
        textView?.removeFromSuperview()
        textView = nil
        window?.makeFirstResponder(self)
        refresh()
    }

    // MARK: Text drawing

    private var textFont: NSFont { NSFont.systemFont(ofSize: snipWidths[widthIndex].text, weight: .semibold) }

    private func beginEditor(at point: CGPoint) {
        let field = NSTextField(frame: .zero)
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.usesSingleLineMode = true
        field.cell?.wraps = false
        field.cell?.isScrollable = true
        field.font = textFont
        field.textColor = snipColors[colorIndex].color
        field.delegate = self
        editor = field
        editorAnchor = point
        fitEditor()
        addSubview(field)
        window?.makeFirstResponder(field)
    }

    /// The field is as wide as what is in it, with room for the next character.
    func fitEditor() {
        guard let field = editor, let selection = selection else { return }
        // The field editor has the text an input method is still composing.
        let text = field.currentEditor()?.string ?? field.stringValue
        let size = snipWidths[widthIndex].text
        let content = (text as NSString).size(withAttributes: [.font: textFont]).width + size
        field.frame = snipTextFieldFrame(at: editorAnchor, content: content, height: size + 8, in: selection)
        // The field draws its text 2 points in from its frame.
        editorPoint = CGPoint(x: field.frame.minX + 2, y: field.frame.minY)
    }

    func controlTextDidChange(_ notification: Notification) { fitEditor() }

    private func commitEditor() {
        guard let field = editor else { return }
        editor = nil
        let text = field.stringValue
        field.removeFromSuperview()
        document.add(SnipShape(tool: .text, color: colorIndex, width: widthIndex, points: [editorPoint], text: text))
        window?.makeFirstResponder(self)
        refresh()
    }

    private func cancelEditor() {
        editor?.removeFromSuperview()
        editor = nil
        window?.makeFirstResponder(self)
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            commitEditor()
            return true
        }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) {
            cancelEditor()
            return true
        }
        return false
    }

    // MARK: Events

    private func location(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach { removeTrackingArea($0) }
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect, .cursorUpdate],
                                       owner: self, userInfo: nil))
    }

    /// The cursor for the pointer at `place`, or for the drag that is going on.
    func cursor(at place: CGPoint) -> SnipCursor {
        switch drag {
        case .move?: return .closedHand
        case .resize(let handle)?: return snipCursor(for: handle)
        case .new?, .draw?: return .crosshair
        case nil: return textView == nil ? snipHoverCursor(at: place, selection: selection) : .crosshair
        }
    }

    private func setCursor(at place: CGPoint) {
        if [toolbar, options, textBar].contains(where: { !$0.isHidden && $0.frame.contains(place) }) {
            NSCursor.arrow.set()
        } else if drag == nil, let field = editor, field.frame.contains(place) {
            NSCursor.iBeam.set()
        } else {
            snipSystemCursor(cursor(at: place)).set()
        }
    }

    override func cursorUpdate(with event: NSEvent) { setCursor(at: location(event)) }

    override func mouseEntered(with event: NSEvent) {
        window?.makeKey()
        setCursor(at: location(event))
    }

    override func mouseExited(with event: NSEvent) { point(at: nil) }

    override func mouseMoved(with event: NSEvent) {
        let place = location(event)
        setCursor(at: place)
        point(at: place)
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        press(at: location(event), clickCount: event.clickCount)
        setCursor(at: location(event))
    }

    override func mouseDragged(with event: NSEvent) {
        move(to: location(event))
        setCursor(at: location(event))
    }

    override func mouseUp(with event: NSEvent) {
        release(at: location(event))
        setCursor(at: location(event))
    }

    /// The button goes down at `place`. An open text is kept first, and the same click goes on: with the text tool it starts the next.
    func press(at place: CGPoint, clickCount: Int = 1) {
        commitEditor()
        pointer = place
        if let rect = selection {
            if textView != nil { return }
            // The handles and the border adjust the area with any tool and with drawings; the drawings stay where they are.
            switch snipHit(at: place, of: rect) {
            case .handle(let handle):
                drag = .resize(handle)
            case .border:
                if tool == nil && clickCount == 2 && rect.contains(place) {
                    perform(.copy)
                    return
                }
                drag = .move(place, rect)
            case .inside:
                if let tool = tool {
                    beginDrawing(tool, at: place)
                    return
                }
                if clickCount == 2 {
                    perform(.copy)
                    return
                }
                drag = .move(place, rect)
            case .outside:
                if document.shapes.isEmpty && tool == nil {
                    onBegin()
                    selection = nil
                    drag = .new(place)
                }
            }
        } else {
            onBegin()
            drag = .new(place)
        }
        refresh()
    }

    private func beginDrawing(_ tool: SnipTool, at place: CGPoint) {
        switch tool {
        case .text: beginEditor(at: CGPoint(x: place.x, y: place.y - snipWidths[widthIndex].text / 2))
        case .step: add(SnipShape(tool: .step, color: colorIndex, width: widthIndex, points: [place], number: document.nextStepNumber))
        default:
            draft = SnipShape(tool: tool, color: colorIndex, width: widthIndex, points: [place])
            drag = .draw
            needsDisplay = true
        }
    }

    func move(to place: CGPoint) {
        pointer = place
        switch drag {
        case .new(let start)?:
            if selection == nil && max(abs(place.x - start.x), abs(place.y - start.y)) < 4 { break }
            selection = snipRect(from: start, to: place, in: bounds)
        case .move(let start, let original)?:
            selection = snipMove(original, dx: (place.x - start.x).rounded(), dy: (place.y - start.y).rounded(), in: bounds)
        case .resize(let handle)?:
            if let rect = selection {
                // The handle that is dragged changes when a side crosses the opposite one.
                let next = snipResize(rect, handle: handle, to: place, in: bounds)
                drag = .resize(snipHandle(at: snipClamp(place, to: bounds), of: next) ?? handle)
                selection = next
            }
        case .draw?:
            if let selection = selection, var shape = draft {
                let inside = snipClamp(place, to: selection)
                if shape.tool == .pen || shape.tool == .highlighter { shape.points.append(inside) }
                else { shape.points = [shape.points[0], inside] }
                draft = shape
            }
        case nil: break
        }
        needsDisplay = true
    }

    func release(at place: CGPoint) {
        let ended = drag
        drag = nil
        if case .new? = ended, selection == nil {
            // A click takes the window under the pointer (the whole display outside every window).
            selection = snipWindow(at: place, in: windows) ?? bounds
        }
        if let rect = selection, rect.width < 2 || rect.height < 2 { selection = nil }
        if case .draw? = ended, let shape = draft {
            draft = nil
            document.add(shape)
        }
        refresh()
    }

    private func key(_ event: NSEvent) -> SnipKey? {
        snipKey(keyCode: event.keyCode, characters: event.charactersIgnoringModifiers ?? "", flags: event.modifierFlags,
                pin: pinKey.map { SnipShortcut(keyCode: $0.keyCode, modifiers: $0.modifiers) })
    }

    override func keyDown(with event: NSEvent) {
        if let action = key(event) { perform(action) }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        // The app is not active under the overlay, so the Edit menu does not reach the text field: send its actions here.
        if editor != nil, event.modifierFlags.contains(.command), let field = window?.firstResponder {
            let actions: [String: Selector] = ["x": #selector(NSText.cut(_:)), "c": #selector(NSText.copy(_:)),
                                               "v": #selector(NSText.paste(_:)), "a": #selector(NSText.selectAll(_:))]
            if let action = actions[(event.charactersIgnoringModifiers ?? "").lowercased()], field.tryToPerform(action, with: nil) { return true }
        }
        guard editor == nil, event.modifierFlags.contains(.command), let action = key(event) else { return super.performKeyEquivalent(with: event) }
        // In text mode Cmd+C copies what is selected.
        if action == .copy, let text = textView, text.chosenText == nil, let responder = window?.firstResponder, responder !== self,
           responder.tryToPerform(#selector(NSText.copy(_:)), with: nil) {
            return true
        }
        perform(action)
        return true
    }

    // MARK: Drawing

    private func colorUnderPointer() -> String? {
        guard let pointer = pointer,
              let pixel = snipPixel(shot.image.cg, x: Int(pointer.x * shot.image.scale), y: Int(pointer.y * shot.image.scale)) else { return nil }
        return snipHex(red: pixel.red, green: pixel.green, blue: pixel.blue)
    }

    private func drawLabel(_ text: String, in rect: CGRect) {
        snipBarColor.setFill()
        NSBezierPath(roundedRect: rect, xRadius: 4, yRadius: 4).fill()
        (text as NSString).draw(at: NSPoint(x: rect.minX + 6, y: rect.minY + 3),
                                withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular),
                                                 .foregroundColor: NSColor.white])
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        snipDraw(shot.image.cg, in: bounds, context: context)
        let clear = selection ?? hovered
        context.saveGState()
        context.setFillColor(NSColor(white: 0, alpha: 0.45).cgColor)
        context.addRect(bounds)
        if let rect = clear { context.addRect(rect) }
        context.fillPath(using: .evenOdd)
        context.restoreGState()

        if let rect = selection {
            context.saveGState()
            context.clip(to: rect)
            snipDrawShapes(document.shapes + (draft.map { [$0] } ?? []), base: shot.image, context: context)
            context.restoreGState()
        }
        if let rect = clear {
            context.setStrokeColor(snipAccent.cgColor)
            context.setLineWidth(selection == nil ? 2 : 1)
            context.stroke(selection == nil ? rect.insetBy(dx: 1, dy: 1) : rect.insetBy(dx: -0.5, dy: -0.5))
        }
        if let rect = selection {
            if textView == nil {
                for handle in SnipHandle.allCases {
                    let center = handle.point(in: rect)
                    let dot = CGRect(x: center.x - 4, y: center.y - 4, width: 8, height: 8)
                    context.setFillColor(NSColor.white.cgColor)
                    context.fillEllipse(in: dot)
                    context.setStrokeColor(snipAccent.cgColor)
                    context.setLineWidth(1.5)
                    context.strokeEllipse(in: dot)
                }
            }
            let pixels = snipPixelRect(rect, scale: shot.image.scale)
            let text = "\(Int(pixels.width)) \u{00D7} \(Int(pixels.height)) px"
            let size = (text as NSString).size(withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)])
            drawLabel(text, in: snipBadgeFrame(selection: rect, size: CGSize(width: size.width.rounded(.up) + 12, height: 20), bounds: bounds))
        }
        drawMagnifier(context)
    }

    private var showsMagnifier: Bool {
        switch drag {
        case .new?, .resize?: return true
        case nil: return selection == nil
        default: return false
        }
    }

    private func drawMagnifier(_ context: CGContext) {
        guard showsMagnifier, let pointer = pointer else { return }
        let side: CGFloat = 120
        let box = snipMagnifierFrame(pointer: pointer, size: CGSize(width: side, height: side + 36), bounds: bounds)
        snipBarColor.setFill()
        NSBezierPath(roundedRect: box, xRadius: 4, yRadius: 4).fill()
        let lens = CGRect(x: box.minX, y: box.minY, width: side, height: side)
        let x = Int(pointer.x * shot.image.scale), y = Int(pointer.y * shot.image.scale)
        let part = CGRect(x: x - 7, y: y - 7, width: 15, height: 15)
        let visible = part.intersection(CGRect(x: 0, y: 0, width: shot.image.cg.width, height: shot.image.cg.height))
        if !visible.isNull, let cut = shot.image.cg.cropping(to: visible) {
            context.saveGState()
            context.clip(to: lens)
            context.interpolationQuality = .none
            snipDraw(cut, in: CGRect(x: lens.minX + (visible.minX - part.minX) * 8, y: lens.minY + (visible.minY - part.minY) * 8,
                                     width: visible.width * 8, height: visible.height * 8), context: context)
            context.restoreGState()
        }
        context.setStrokeColor(snipAccent.cgColor)
        context.setLineWidth(1)
        context.stroke(CGRect(x: lens.minX + 56, y: lens.minY + 56, width: 8, height: 8))
        context.stroke(lens)
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular),
                                                         .foregroundColor: NSColor.white]
        ("\(x), \(y)" as NSString).draw(at: NSPoint(x: box.minX + 6, y: lens.maxY + 3), withAttributes: attributes)
        (("\(colorUnderPointer() ?? "")  C: copy") as NSString).draw(at: NSPoint(x: box.minX + 6, y: lens.maxY + 18), withAttributes: attributes)
    }
}
