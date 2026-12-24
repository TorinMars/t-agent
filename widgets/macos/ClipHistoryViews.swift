// T-Attention desktop widget: the views of the clipboard history panel. See main.swift for the overview and the build.
import AppKit

// MARK: - Clipboard history: views
//
// The panel is dark in both appearances (like the bubble), in the window's material. Every view here lays itself out from frames, so the offscreen
// renders show what the screen shows. They take no decisions: ClipHistoryModel.swift gives them a ClipPanelContent.

let clipHairline = NSColor.white.withAlphaComponent(0.12)
let clipEdge = NSColor.white.withAlphaComponent(0.18)

/// The key panel of the history: it takes the keyboard without activating this app, as the pinned task panel does.
func makeClipPanel(width: CGFloat, key: Bool) -> FloatingPanel {
    let panel = makePanel(size: NSSize(width: width, height: 100))
    panel.acceptsKey = key
    panel.appearance = NSAppearance(named: .darkAqua)
    panel.acceptsMouseMovedEvents = key
    return panel
}

enum ClipPanelState: Equatable {
    case loading, empty, noMatch, unreachable, off, list
}

enum ClipFooter: Equatable {
    case hidden
    case keys(pinned: Bool, hasRow: Bool, total: Int)
    case deleted
    case pasteDenied
    case message(String)
}

/// One row as the list shows it.
struct ClipRowContent: Equatable {
    var row: ClipRow
    var hint: String
    var current: Bool
    var query: String
    var separatorAbove: Bool
}

struct ClipPanelContent {
    var state: ClipPanelState
    var rows: [ClipRowContent]
    var highlight: Int
    var footer: ClipFooter
    var confirm: Bool
}

func clipFooterKeys(pinned: Bool) -> String {
    ["\u{23CE} " + L("Copy"), "\u{2325}\u{23CE} " + L("Paste"), "\u{2325}P " + (pinned ? L("Unpin") : L("Pin")), "\u{2325}\u{232B} " + L("Delete")]
        .joined(separator: "   ")
}

// Not one "{1} entries" template: the page's dictionary would also match it against "Pinned entries".
func clipCountText(_ total: Int) -> String { total == 1 ? L("1 entry") : String(total) + " " + L("entries") }

/// What VoiceOver reads for a row.
func clipRowSpeech(_ content: ClipRowContent) -> String {
    var parts = [content.row.isPicture ? L("Picture") : String(content.row.text.prefix(300)).oneLine, L("copied on {1}", content.row.device)]
    if !content.row.pin.isEmpty {
        parts.append(L("pinned as {1}", content.row.pin.uppercased()))
    } else if content.hint.count > 1 {
        parts.append(L("Shortcut Command {1}", String(content.hint.dropFirst())))
    }
    return parts.joined(separator: ", ")
}

private func clipLabel(_ text: String, size: CGFloat, color: NSColor, alignment: NSTextAlignment = .left) -> NSTextField {
    let label = NSTextField(labelWithString: text)
    label.font = .systemFont(ofSize: size)
    label.textColor = color
    label.alignment = alignment
    label.lineBreakMode = .byTruncatingTail
    label.maximumNumberOfLines = 1
    return label
}

private func clipLine(_ text: String, size: CGFloat, color: NSColor, at point: NSPoint, width: CGFloat, alignment: NSTextAlignment = .left) {
    let style = NSMutableParagraphStyle()
    style.alignment = alignment
    style.lineBreakMode = .byTruncatingTail
    let font = NSFont.systemFont(ofSize: size)
    (text as NSString).draw(in: NSRect(x: point.x, y: point.y, width: width, height: ceil(font.ascender - font.descender) + 1),
                            withAttributes: [.font: font, .foregroundColor: color, .paragraphStyle: style])
}

// MARK: A row

/// One entry: a mark (the check of what is on this Mac's clipboard, else the pin), the text or the picture, the device and the shortcut.
final class ClipRowView: NSView {
    static let left: CGFloat = 10  // where the mark is
    static let textLeft: CGFloat = 29
    static let right: CGFloat = 10
    static let hintWidth: CGFloat = 28

    var content: ClipRowContent { didSet { if content != oldValue { cache = nil; needsDisplay = true } } }
    var highlighted = false {
        didSet {
            guard highlighted != oldValue else { return }
            cache = nil
            needsDisplay = true
            setAccessibilitySelected(highlighted)
        }
    }
    var thumbnail: NSImage? { didSet { needsDisplay = true } }
    var onPick: (Bool) -> Void = { _ in }  // true: with Option
    private var cache: NSAttributedString?
    private(set) var shownText = ""  // for --self-test: the text as it was last cut

    init(_ content: ClipRowContent) {
        self.content = content
        super.init(frame: NSRect(x: 0, y: 0, width: ClipPanelMetrics.width, height: ClipPanelMetrics.row))
        setAccessibilityElement(true)
        setAccessibilityRole(.row)
        setAccessibilityLabel(clipRowSpeech(content))
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var isFlipped: Bool { true }

    var height: CGFloat {
        (content.row.isPicture ? ClipPanelMetrics.pictureRow : ClipPanelMetrics.row) + (content.separatorAbove ? ClipPanelMetrics.separator : 0)
    }

    /// The row without the separator's room above it.
    var body: NSRect {
        let top = content.separatorAbove ? ClipPanelMetrics.separator : 0
        return NSRect(x: 0, y: top, width: bounds.width, height: bounds.height - top)
    }

    private var deviceWidth: CGFloat {
        ceil((content.row.device as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 11)]).width)
    }

    private var textWidth: CGFloat {
        bounds.width - ClipRowView.textLeft - ClipRowView.right - ClipRowView.hintWidth - 8 - min(110, deviceWidth) - 10
    }

    private func attributed(_ glyphs: [ClipGlyph]) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let color: NSColor = highlighted ? .white : .labelColor
        let dim: NSColor = highlighted ? NSColor.white.withAlphaComponent(0.78) : .tertiaryLabelColor
        var run = ""
        var style = (dim: false, bold: false)
        func flush() {
            guard !run.isEmpty else { return }
            out.append(NSAttributedString(string: run, attributes: [
                .font: NSFont.systemFont(ofSize: 13, weight: style.bold ? .bold : .regular), .foregroundColor: style.dim ? dim : color]))
            run = ""
        }
        for glyph in glyphs {
            if glyph.dim != style.dim || glyph.bold != style.bold {
                flush()
                style = (glyph.dim, glyph.bold)
            }
            run += glyph.text
        }
        flush()
        return out
    }

    func text(width: CGFloat) -> NSAttributedString {
        if let cache = cache { return cache }
        let glyphs = clipCut(clipRowGlyphs(content.row, query: content.query)) { attributed($0).size().width <= width }
        shownText = glyphs.map { $0.text }.joined()
        let made = attributed(glyphs)
        cache = made
        return made
    }

    /// For --self-test: what is drawn.
    func cutText() -> String {
        _ = text(width: textWidth)
        return shownText
    }

    override func draw(_ dirtyRect: NSRect) {
        let body = self.body
        if content.separatorAbove {
            clipHairline.setFill()
            NSRect(x: 10, y: (ClipPanelMetrics.separator - 1) / 2, width: bounds.width - 20, height: 1).fill()
        }
        if highlighted {
            NSColor.selectedContentBackgroundColor.setFill()
            NSBezierPath(roundedRect: body.insetBy(dx: ClipPanelMetrics.margin, dy: 0), xRadius: 4, yRadius: 4).fill()
        }
        let dim: NSColor = highlighted ? NSColor.white.withAlphaComponent(0.78) : .tertiaryLabelColor
        drawMark(body, color: highlighted ? NSColor.white.withAlphaComponent(0.78) : .secondaryLabelColor)
        let middle = body.minY + body.height / 2
        if content.row.isPicture {
            var x = ClipRowView.textLeft
            if let image = thumbnail, image.size.width > 0, image.size.height > 0 {
                let scale = min(ClipPanelMetrics.thumbnailHeight / image.size.height, ClipPanelMetrics.thumbnailWidth / image.size.width, 1)
                let size = NSSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
                let rect = NSRect(x: x, y: (middle - size.height / 2).rounded(), width: size.width, height: size.height)
                NSGraphicsContext.saveGraphicsState()
                NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3).addClip()
                image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                NSGraphicsContext.restoreGraphicsState()
                x = rect.maxX + 8
            }
            clipLine(L("Picture"), size: 13, color: highlighted ? .white : .labelColor, at: NSPoint(x: x, y: middle - 8), width: 120)
        } else {
            let text = self.text(width: textWidth)
            text.draw(in: NSRect(x: ClipRowView.textLeft, y: middle - 8.5, width: textWidth + 2, height: 18))
        }
        let hintLeft = bounds.width - ClipRowView.right - ClipRowView.hintWidth
        clipLine(content.hint, size: 11, color: dim, at: NSPoint(x: hintLeft, y: middle - 7), width: ClipRowView.hintWidth, alignment: .right)
        let device = min(110, deviceWidth)
        clipLine(content.row.device, size: 11, color: dim, at: NSPoint(x: hintLeft - 8 - device, y: middle - 7), width: device + 1)
    }

    private func drawMark(_ body: NSRect, color: NSColor) {
        let name = content.current ? "checkmark" : (content.row.pin.isEmpty ? nil : "pin")
        guard let symbol = name else { return }
        let middle = body.minY + body.height / 2
        guard let image = symbolImage(symbol, pointSize: 11) else {
            clipLine(content.current ? "\u{2713}" : "\u{2022}", size: 12, color: color, at: NSPoint(x: ClipRowView.left, y: middle - 8), width: 14)
            return
        }
        let size = image.size
        let rect = NSRect(x: ClipRowView.left + ((14 - size.width) / 2).rounded(), y: (middle - size.height / 2).rounded(), width: size.width, height: size.height)
        tintedImage(image, color).draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseUp(with event: NSEvent) {
        guard body.contains(convert(event.locationInWindow, from: nil)) else { return }
        onPick(event.modifierFlags.contains(.option))
    }

    override func accessibilityPerformPress() -> Bool {
        onPick(false)
        return true
    }
}

/// The rows, as a table for assistive tools. The pointer over a row highlights it.
final class ClipListView: NSView {
    var rows: [ClipRowView] = []
    var onHover: (Int) -> Void = { _ in }
    private var pointer: NSPoint?

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        setAccessibilityElement(true)
        setAccessibilityRole(.table)
        setAccessibilityLabel(L("Clipboard history"))
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Only a pointer that moved: a panel that opens under it, or a list that scrolls under it, keeps the highlight.
    override func mouseMoved(with event: NSEvent) {
        let now = NSEvent.mouseLocation
        defer { pointer = now }
        guard let before = pointer, before != now else { return }
        let point = convert(event.locationInWindow, from: nil)
        if let index = rows.firstIndex(where: { $0.frame.contains(point) }) { onHover(index) }
    }

    func forgetPointer() { pointer = NSEvent.mouseLocation }
}

// MARK: Parts of the panel

private final class ClipHairlineView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        clipHairline.setFill()
        bounds.fill()
    }
}

/// The light hairline edge over the material.
private final class ClipPanelEdgeView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        clipEdge.setStroke()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: ClipPanelMetrics.radius, yRadius: ClipPanelMetrics.radius).stroke()
    }
}

/// Three dim placeholder rows while the first list loads.
private final class ClipPlaceholderView: NSView {
    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.white.withAlphaComponent(0.12).setFill()
        for (index, width) in [240, 310, 180].enumerated() {
            NSBezierPath(roundedRect: NSRect(x: 29, y: CGFloat(index) * ClipPanelMetrics.row + 8, width: CGFloat(width), height: 8), xRadius: 4, yRadius: 4).fill()
        }
    }
}

/// A button of the panel: a filled one in a state or the question, a link in the footer. It draws itself because the window is never the main one.
final class ClipButton: NSButton {
    enum Kind { case filled, destructive, link }
    let kind: Kind
    var focused = false { didSet { needsDisplay = true } }
    var onPress: () -> Void = {}

    init(_ title: String, kind: Kind) {
        self.kind = kind
        super.init(frame: .zero)
        self.title = title
        isBordered = false
        refusesFirstResponder = true
        focusRingType = .none
        target = self
        action = #selector(pressed)
        setAccessibilityLabel(title)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private var text: NSAttributedString {
        let color: NSColor = kind == .link ? .controlAccentColor : (kind == .destructive ? .systemRed : .labelColor)
        return NSAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: kind == .link ? 11 : 12), .foregroundColor: color])
    }

    var fitting: NSSize { NSSize(width: ceil(text.size().width) + (kind == .link ? 4 : 28), height: kind == .link ? 18 : 22) }

    override func draw(_ dirtyRect: NSRect) {
        if kind != .link {
            NSColor.white.withAlphaComponent(isHighlighted ? 0.24 : 0.14).setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 2, dy: 2), xRadius: 5, yRadius: 5).fill()
        }
        if focused {
            NSColor.controlAccentColor.withAlphaComponent(0.75).setStroke()
            let ring = NSBezierPath(roundedRect: bounds.insetBy(dx: 1.5, dy: 1.5), xRadius: 6, yRadius: 6)
            ring.lineWidth = 3
            ring.stroke()
        }
        let size = text.size()
        text.draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2))
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    @objc private func pressed() { onPress() }
}

/// "Clear the history?" over the panel; Cancel has the focus first.
final class ClipConfirmView: NSView {
    let cancel = ClipButton(L("Cancel"), kind: .filled)
    let clear = ClipButton(L("Clear"), kind: .destructive)
    private let message = NSTextField(wrappingLabelWithString: L("Clear the history? Pinned entries stay. This cannot be undone."))
    private var box = NSRect.zero

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        message.font = .systemFont(ofSize: 13)
        message.textColor = .labelColor
        cancel.focused = true
        [message, cancel, clear].forEach(addSubview)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func switchFocus() {
        let next = cancel.focused
        cancel.focused = !next
        clear.focused = next
    }

    func arrange() {
        let width: CGFloat = 300
        let text = ceil(message.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - 32, height: 200)).height ?? 36)
        let height = 14 + text + 14 + 22 + 12
        box = NSRect(x: ((bounds.width - width) / 2).rounded(), y: max(4, ((bounds.height - height) / 2).rounded()), width: width, height: height)
        message.frame = NSRect(x: box.minX + 16, y: box.minY + 14, width: width - 32, height: text)
        let clearSize = clear.fitting
        let cancelSize = cancel.fitting
        clear.frame = NSRect(x: box.maxX - 16 - clearSize.width, y: message.frame.maxY + 14, width: clearSize.width, height: clearSize.height)
        cancel.frame = NSRect(x: clear.frame.minX - 4 - cancelSize.width, y: clear.frame.minY, width: cancelSize.width, height: cancelSize.height)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.45).setFill()
        bounds.fill(using: .sourceOver)
        NSColor(srgbRed: 0x2C / 255, green: 0x2C / 255, blue: 0x2F / 255, alpha: 1).setFill()
        let path = NSBezierPath(roundedRect: box, xRadius: 8, yRadius: 8)
        path.fill()
        clipEdge.setStroke()
        path.stroke()
    }

    // A click beside the buttons does nothing: the question is answered with them or with Esc.
    override func hitTest(_ point: NSPoint) -> NSView? {
        guard frame.contains(point) else { return nil }
        let local = convert(point, from: superview)
        return [cancel, clear].first { $0.frame.contains(local) } ?? self
    }
}

/// The search field: borderless, with the keyboard from the start.
func makeClipSearchField() -> NSTextField {
    let field = NSTextField()
    field.isBordered = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = .systemFont(ofSize: 13)
    field.textColor = .labelColor
    field.usesSingleLineMode = true
    field.cell?.isScrollable = true
    field.placeholderAttributedString = NSAttributedString(string: L("Type to search"), attributes: [
        .font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.tertiaryLabelColor])
    field.setAccessibilityLabel(L("Type to search"))
    return field
}

// MARK: The panel

final class ClipPanelView: NSView {
    let field = makeClipSearchField()
    let clearSearchButton = PanelButton(label: L("Clear search"), symbol: "xmark.circle", symbolSize: 12)
    let scroll = NSScrollView()
    let list = ClipListView(frame: .zero)
    private let background = makeBackground(radius: ClipPanelMetrics.radius)
    private let edge = ClipPanelEdgeView()
    private let magnifier = NSImageView()
    private let searchLine = ClipHairlineView()
    private let footerLine = ClipHairlineView()
    private let footerLeft = clipLabel("", size: 11, color: .tertiaryLabelColor)
    private let footerRight = clipLabel("", size: 11, color: .tertiaryLabelColor, alignment: .right)
    private let settingsButton = ClipButton(L("Open Settings"), kind: .link)
    private let message = clipLabel("", size: 13, color: .secondaryLabelColor, alignment: .center)
    private let stateButton = ClipButton("", kind: .filled)
    private let placeholder = ClipPlaceholderView()
    private(set) var confirm: ClipConfirmView?

    var onPick: (Int, Bool) -> Void = { _, _ in }
    var onHover: (Int) -> Void = { _ in }
    var onClearSearch: () -> Void = {}
    var onRetry: () -> Void = {}
    var onOpenPage: () -> Void = {}
    var onOpenSettings: () -> Void = {}
    var onConfirm: (Bool) -> Void = { _ in }
    var thumbnails: [String: NSImage] = [:]

    private var state = ClipPanelState.loading

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        appearance = NSAppearance(named: .darkAqua)
        magnifier.image = symbolImage("magnifyingglass", pointSize: 12)
        magnifier.contentTintColor = .tertiaryLabelColor
        clearSearchButton.translatesAutoresizingMaskIntoConstraints = true
        clearSearchButton.target = self
        clearSearchButton.action = #selector(clearSearchPressed)
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        scroll.documentView = list
        settingsButton.onPress = { [weak self] in self?.onOpenSettings() }
        stateButton.onPress = { [weak self] in
            guard let self = self else { return }
            if self.state == .off { self.onOpenPage() } else { self.onRetry() }
        }
        [background, magnifier, field, clearSearchButton, searchLine, scroll, placeholder, message, stateButton, footerLine, footerLeft, footerRight,
         settingsButton, edge].forEach(addSubview)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    @objc private func clearSearchPressed() { onClearSearch() }

    var footerText: String { footerLine.isHidden ? "" : footerLeft.stringValue + (footerRight.isHidden ? "" : "|" + footerRight.stringValue) }
    var messageText: String { message.isHidden ? "" : message.stringValue }
    var stateButtonTitle: String { stateButton.isHidden ? "" : stateButton.title }
    var settingsShown: Bool { !settingsButton.isHidden }

    private func makeRows(_ content: ClipPanelContent) {
        let same = list.rows.count == content.rows.count && zip(list.rows, content.rows).allSatisfy { $0.content.row.id == $1.row.id }
        if !same {
            list.rows.forEach { $0.removeFromSuperview() }
            list.rows = content.rows.map { ClipRowView($0) }
            list.rows.forEach(list.addSubview)
        }
        for (index, view) in list.rows.enumerated() {
            view.content = content.rows[index]
            view.highlighted = index == content.highlight
            view.thumbnail = content.rows[index].row.image.flatMap { thumbnails[$0] }
            view.onPick = { [weak self] option in self?.onPick(index, option) }
            view.setAccessibilityLabel(clipRowSpeech(content.rows[index]))
        }
        list.setAccessibilityChildren(list.rows)
    }

    /// Lays out everything for `content` and answers the panel's height, at most `maxHeight`.
    @discardableResult
    func show(_ content: ClipPanelContent, maxHeight: CGFloat) -> CGFloat {
        let width = ClipPanelMetrics.width
        state = content.state
        list.onHover = { [weak self] index in self?.onHover(index) }
        makeRows(content.state == .list ? content : ClipPanelContent(state: content.state, rows: [], highlight: 0, footer: content.footer, confirm: false))

        let top = ClipPanelMetrics.search + 1
        var listHeight: CGFloat = 0
        for view in list.rows {
            view.frame = NSRect(x: 0, y: ClipPanelMetrics.listPadding + listHeight, width: width, height: view.height)
            listHeight += view.height
        }
        let documentHeight = listHeight + 2 * ClipPanelMetrics.listPadding

        let footerHeight = content.footer == .hidden ? 0 : ClipPanelMetrics.footer + 1
        var body: CGFloat
        switch content.state {
        case .list: body = min(documentHeight, maxHeight - top - footerHeight)
        case .loading: body = 3 * ClipPanelMetrics.row + 2 * ClipPanelMetrics.listPadding
        case .empty, .noMatch: body = 62
        case .unreachable, .off: body = 92
        }
        var height = top + body + footerHeight
        if content.confirm { height = max(height, 180) }
        body = height - top - footerHeight
        frame = NSRect(x: 0, y: 0, width: width, height: height)
        background.frame = bounds
        edge.frame = bounds

        magnifier.frame = NSRect(x: 10, y: (ClipPanelMetrics.search - 14) / 2, width: 14, height: 14)
        let hasText = !field.stringValue.isEmpty
        field.frame = NSRect(x: 29, y: (ClipPanelMetrics.search - 17) / 2, width: width - 29 - (hasText ? 34 : 10), height: 17)
        clearSearchButton.isHidden = !hasText
        clearSearchButton.frame = NSRect(x: width - 30, y: (ClipPanelMetrics.search - 20) / 2, width: 20, height: 20)
        searchLine.frame = NSRect(x: 0, y: ClipPanelMetrics.search, width: width, height: 1)

        scroll.isHidden = content.state != .list
        scroll.frame = NSRect(x: 0, y: top, width: width, height: body)
        list.frame = NSRect(x: 0, y: 0, width: width, height: documentHeight)

        placeholder.isHidden = content.state != .loading
        placeholder.frame = NSRect(x: 0, y: top + ClipPanelMetrics.listPadding, width: width, height: 3 * ClipPanelMetrics.row)

        let texts: [ClipPanelState: String] = [.empty: L("Nothing copied yet"), .noMatch: L("No matches"), .unreachable: L("Could not reach T-Agent"),
                                               .off: L("Shared clipboard is off")]
        message.isHidden = texts[content.state] == nil
        message.stringValue = texts[content.state] ?? ""
        message.frame = NSRect(x: 16, y: top + 22, width: width - 32, height: 18)
        stateButton.isHidden = content.state != .unreachable && content.state != .off
        stateButton.title = content.state == .off ? L("Open its page") : L("Try again")
        stateButton.setAccessibilityLabel(stateButton.title)
        let buttonSize = stateButton.fitting
        stateButton.frame = NSRect(x: ((width - buttonSize.width) / 2).rounded(), y: top + 50, width: buttonSize.width, height: buttonSize.height)

        showFooter(content.footer, top: height - footerHeight)

        confirm?.removeFromSuperview()
        if content.confirm {
            let view = confirm ?? ClipConfirmView(frame: .zero)
            view.frame = bounds
            view.cancel.onPress = { [weak self] in self?.onConfirm(false) }
            view.clear.onPress = { [weak self] in self?.onConfirm(true) }
            addSubview(view, positioned: .below, relativeTo: edge)
            view.arrange()
            confirm = view
        } else {
            confirm = nil
        }
        needsDisplay = true
        return height
    }

    private func showFooter(_ footer: ClipFooter, top: CGFloat) {
        let width = ClipPanelMetrics.width
        var left = ""
        var right = ""
        var settings = false
        switch footer {
        case .hidden: break
        case .keys(let pinned, let hasRow, let total):
            left = hasRow ? clipFooterKeys(pinned: pinned) : ""
            right = clipCountText(total)
        case .deleted: left = L("Deleted") + "   \u{2318}Z " + L("Undo")
        case .pasteDenied:
            left = L("Copied. Allow pasting in System Settings")
            settings = true
        case .message(let text): left = text
        }
        let hidden = footer == .hidden
        footerLine.isHidden = hidden
        footerLeft.isHidden = hidden
        footerRight.isHidden = hidden || right.isEmpty
        settingsButton.isHidden = !settings
        footerLine.frame = NSRect(x: 0, y: top, width: width, height: 1)
        footerLeft.textColor = footer == .deleted || footer == .pasteDenied ? .secondaryLabelColor : .tertiaryLabelColor
        footerLeft.stringValue = left
        footerRight.stringValue = right
        let y = top + 1 + (ClipPanelMetrics.footer - 14) / 2
        let rightWidth = right.isEmpty ? 0 : ceil(footerRight.cell?.cellSize.width ?? 0) + 2
        footerRight.frame = NSRect(x: width - 10 - rightWidth, y: y, width: rightWidth, height: 14)
        let size = settingsButton.fitting
        settingsButton.frame = NSRect(x: width - 10 - size.width, y: top + 1 + (ClipPanelMetrics.footer - size.height) / 2, width: size.width, height: size.height)
        footerLeft.frame = NSRect(x: 8, y: y, width: width - 16 - (settings ? size.width + 8 : rightWidth + 4), height: 14)
    }

    /// Scrolls so that the highlighted row is in view; the first row shows the very top.
    func reveal(_ index: Int) {
        guard index >= 0, index < list.rows.count else { return }
        let clip = scroll.contentView
        let row = list.rows[index]
        var y = clip.bounds.origin.y
        if index == 0 {
            y = 0
        } else if row.frame.minY + row.body.minY < y + ClipPanelMetrics.listPadding {
            y = row.frame.minY + row.body.minY - ClipPanelMetrics.listPadding
        } else if row.frame.maxY > y + clip.bounds.height - ClipPanelMetrics.listPadding {
            y = row.frame.maxY - clip.bounds.height + ClipPanelMetrics.listPadding
        }
        y = max(0, min(y, list.frame.height - clip.bounds.height))
        clip.scroll(to: NSPoint(x: 0, y: y))
        scroll.reflectScrolledClipView(clip)
    }
}

// MARK: The preview

struct ClipPreviewContent {
    var text: String?  // nil for a picture
    var image: NSImage?
    var meta: [String]
}

/// The whole text (monospaced) or the picture, then where and when it was copied.
final class ClipPreviewView: NSView {
    private let background = makeBackground(radius: ClipPanelMetrics.radius)
    private let edge = ClipPanelEdgeView()
    private let scroll = NSScrollView()
    private let body = NSTextView()
    private let picture = NSImageView()
    private let line = ClipHairlineView()
    private var metaLabels: [NSTextField] = []
    private(set) var shownText = ""
    private(set) var shownMeta: [String] = []
    var showsPicture: Bool { !picture.isHidden }

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        appearance = NSAppearance(named: .darkAqua)
        body.isEditable = false
        body.isSelectable = false
        body.drawsBackground = false
        body.textContainerInset = .zero
        body.textContainer?.lineFragmentPadding = 0
        body.textContainer?.widthTracksTextView = true
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.scrollerStyle = .overlay
        scroll.documentView = body
        picture.imageScaling = .scaleProportionallyUpOrDown
        [background, scroll, picture, line, edge].forEach(addSubview)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Lays out for `content`; answers the height, at most `maxHeight`.
    @discardableResult
    func show(_ content: ClipPreviewContent, maxHeight: CGFloat) -> CGFloat {
        let width = ClipPanelMetrics.previewWidth
        let inner = width - 24
        metaLabels.forEach { $0.removeFromSuperview() }
        metaLabels = content.meta.map { clipLabel($0, size: 11, color: .tertiaryLabelColor) }
        metaLabels.forEach { addSubview($0, positioned: .below, relativeTo: edge) }
        shownMeta = content.meta
        let metaHeight = CGFloat(content.meta.count) * 16 + 15
        let room = max(40, maxHeight - metaHeight - 1)
        var bodyHeight: CGFloat
        scroll.isHidden = content.text == nil
        picture.isHidden = content.text != nil
        shownText = content.text ?? ""
        if let text = content.text {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byWordWrapping
            style.minimumLineHeight = 17
            style.maximumLineHeight = 17
            body.textStorage?.setAttributedString(NSAttributedString(string: text, attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular), .foregroundColor: NSColor.labelColor, .paragraphStyle: style]))
            body.frame = NSRect(x: 0, y: 0, width: inner, height: 17)
            var used: CGFloat = 17
            if let manager = body.layoutManager, let container = body.textContainer {
                container.containerSize = NSSize(width: inner, height: .greatestFiniteMagnitude)
                manager.ensureLayout(for: container)
                used = ceil(manager.usedRect(for: container).height)
            }
            body.frame = NSRect(x: 0, y: 0, width: inner, height: used)
            bodyHeight = min(used + 20, room)
            scroll.frame = NSRect(x: 12, y: 10, width: inner, height: bodyHeight - 20)
            scroll.contentView.scroll(to: .zero)
        } else {
            let size = content.image?.size ?? NSSize(width: 16, height: 9)
            let fitted = size.width > 0 ? min(inner * size.height / size.width, max(20, room - 32)) : inner * 9 / 16
            bodyHeight = fitted + 32
            picture.image = content.image
            picture.frame = NSRect(x: 12, y: 16, width: inner, height: fitted)
        }
        line.frame = NSRect(x: 0, y: bodyHeight, width: width, height: 1)
        for (index, label) in metaLabels.enumerated() {
            label.frame = NSRect(x: 10, y: bodyHeight + 8 + CGFloat(index) * 16, width: inner, height: 16)
        }
        let height = bodyHeight + 1 + metaHeight
        frame = NSRect(x: 0, y: 0, width: width, height: height)
        background.frame = bounds
        edge.frame = bounds
        needsDisplay = true
        return height
    }
}
