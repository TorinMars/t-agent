// T-Attention desktop widget: the pointer and the line. Clicks pass through the line's window, so the hover is watched from
// outside, and the panel's title row moves the line and holds its menu. See main.swift for the overview and the build.
import AppKit

// MARK: - Clicks pass through the line
//
// With "Clicks pass through the line" (on by default) the line's window ignores the mouse: every click, drag and scroll in
// its box goes to the window below, done by the system, with no permission. Sending a click on to another app would need the
// Accessibility permission, which this binary would lose at every update (it is built again, so its signature changes).
// The window then gets no events of its own: the hover comes from a global and a local monitor of pointer moves (mouse
// events need no permission; nothing polls). The panel opens once the pointer has rested in the box for hoverDwell with no
// button down (something under the line is often what the pointer is on its way to), and closes by the same rules as with
// the tracking area. When the global monitor cannot be installed, clicks do not pass through (the line could never open
// the panel) and /tick says so, for the settings card. A monitor that installs and never fires cannot be detected: the
// switch on the settings card is the way back.

/// How long the pointer rests on the line before the panel opens, while clicks pass through.
let hoverDwell: TimeInterval = 0.25

/// The pointer watching, the panel's drag and the menu (stored properties cannot live in the extension).
final class LinePointerState {
    var inside = false  // the pointer is over the line, as the monitors saw it last
    var monitors: [Any] = []
    var blocked = false  // the global monitor could not be installed; cleared by turning the switch off
    var dwell: Timer?  // runs while the pointer rests on the line and the panel is not open yet
    /// Whether a mouse button is down when the dwell ends; --self-test replaces it.
    var buttonsDown: () -> Bool = { NSEvent.pressedMouseButtons != 0 }
    /// Installs the global monitor; nil: NSEvent's on screen, none offscreen. --self-test makes it fail.
    var installGlobal: ((NSEvent.EventTypeMask, @escaping (NSEvent) -> Void) -> Any?)?
    var drag: (line: NSPoint, panel: NSPoint)?  // the two origins when a drag of the panel's title row began
    /// The drag area of the panel's title row.
    let handle = PanelHandle()
    /// The "..." button of the title row: the line's menu.
    let moreButton = PanelButton(label: "\u{22EF}", fontSize: 14, symbol: "ellipsis", symbolSize: 13)
    /// Shows a menu under a view; --self-test replaces it.
    var showMenu: (NSMenu, NSView) -> Void = { menu, view in
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: view.isFlipped ? view.bounds.height + 4 : -4), in: view)
    }
}

/// The drag area of the panel's title row: a press and a move of 3 pt drags the line and the panel together.
final class PanelHandle: NSView {
    var onDragBegin: () -> Void = {}
    var onDragMove: (CGFloat, CGFloat) -> Void = { _, _ in }
    var onDragEnd: (NSPoint) -> Void = { _ in }
    var contextMenu: () -> NSMenu? = { nil }
    /// Where the pointer is on the screen; --self-test replaces it (the panel moves under the pointer, so the event's
    /// own location would not do).
    var pointerLocation: () -> NSPoint = { NSEvent.mouseLocation }
    private var start: NSPoint?
    private var moved = false

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func menu(for event: NSEvent) -> NSMenu? { contextMenu() }

    override func mouseDown(with event: NSEvent) {
        if event.modifierFlags.contains(.control) {  // control-click is a right click; not a drag
            if let menu = contextMenu() { NSMenu.popUpContextMenu(menu, with: event, for: self) }
            return
        }
        start = pointerLocation()
        moved = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = start else { return }
        let now = pointerLocation()
        if !moved {
            if hypot(now.x - start.x, now.y - start.y) < 3 { return }
            moved = true
            onDragBegin()
        }
        onDragMove(now.x - start.x, now.y - start.y)
    }

    override func mouseUp(with event: NSEvent) {
        start = nil
        if moved {
            moved = false
            onDragEnd(pointerLocation())
        }
    }
}

extension WidgetController {
    var linePassesThrough: Bool { partD.prefs.linePassThrough && !hover.blocked }

    /// Puts the switch in effect: whether the pointer is watched, and whether the line's window takes the mouse.
    func applyLinePassThrough() {
        if !partD.prefs.linePassThrough { hover.blocked = false }  // turning it on again tries again
        if linePassesThrough { watchPointer() }
        if !linePassesThrough {
            hover.monitors.forEach { NSEvent.removeMonitor($0) }
            hover.monitors = []
            cancelDwell()
            hover.inside = false
        }
        widget.ignoresMouseEvents = linePassesThrough
    }

    private func watchPointer() {
        // --self-test and --render-sample install no event monitors.
        let real: ((NSEvent.EventTypeMask, @escaping (NSEvent) -> Void) -> Any?)? =
            options.offscreen ? nil : { NSEvent.addGlobalMonitorForEvents(matching: $0, handler: $1) }
        guard hover.monitors.isEmpty, let install = hover.installGlobal ?? real else { return }
        // The downs restart the dwell, the ups start it after a press.
        let events: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
                                             .leftMouseDown, .rightMouseDown, .otherMouseDown,
                                             .leftMouseUp, .rightMouseUp, .otherMouseUp]
        let moved: (NSEvent) -> Void = { [weak self] event in
            // A quick click may be over by now, so a down counts by its type.
            let down = [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains(event.type)
            self?.pointerMoved(to: NSEvent.mouseLocation, buttonsDown: down || NSEvent.pressedMouseButtons != 0)
        }
        // Global: events that go to other apps (and so what is below the line). Local: those that come to this one.
        guard let global = install(events, moved) else {
            hover.blocked = true
            FileHandle.standardError.write(Data("T-Attention window: the pointer cannot be watched, so clicks do not pass through the line\n".utf8))
            return
        }
        hover.monitors.append(global)
        if let local = NSEvent.addLocalMonitorForEvents(matching: events, handler: { event in
            moved(event)
            return event
        }) {
            hover.monitors.append(local)
        }
    }

    /// The pointer is at `point` of the screen. Resting on the line with no button down opens the panel; a drag of
    /// something in another app (a scroll bar under the line) does not.
    func pointerMoved(to point: NSPoint, buttonsDown: Bool) {
        guard linePassesThrough, !dragging else { return }
        guard lineHolds(point) else {
            cancelDwell()
            guard hover.inside else { return }
            hover.inside = false
            // Straight into the panel is no exit: its own tracking area reports leaving it.
            if !(detailShown && detail.frame.contains(point)) { pointerExited() }
            return
        }
        guard !hover.inside else { return }
        if buttonsDown { return cancelDwell() }
        if detailShown { return lineRested() }  // nothing to flash open: only keep it from closing
        guard hover.dwell == nil else { return }
        let timer = Timer(timeInterval: hoverDwell, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            self.hover.dwell = nil
            if self.linePassesThrough && !self.dragging && !self.hover.buttonsDown() { self.lineRested() }
        }
        RunLoop.main.add(timer, forMode: .common)
        hover.dwell = timer
    }

    private func lineRested() {
        cancelDwell()
        hover.inside = true
        pointerEntered()
    }

    func cancelDwell() {
        hover.dwell?.invalidate()
        hover.dwell = nil
    }

    // MARK: The panel's title row

    /// The drag area and the "..." of the title row (installSearchBar places them).
    func buildTitleControls() {
        let handle = hover.handle
        handle.onDragBegin = { [weak self] in self?.panelDragBegan() }
        handle.onDragMove = { [weak self] dx, dy in self?.panelDragMoved(dx, dy) }
        handle.onDragEnd = { [weak self] point in self?.panelDragEnded(pointer: point) }
        handle.contextMenu = { [weak self] in self?.makeMenu([]) }
        handle.setAccessibilityElement(false)
        let more = hover.moreButton
        more.target = self
        more.action = #selector(moreClicked)
        updateTitleControls()
    }

    /// Their words, with the counts that were the line's tooltip: a window that ignores the mouse shows none.
    func updateTitleControls() {
        hover.moreButton.toolTip = L("More")
        hover.moreButton.setAccessibilityLabel(L("More"))
        hover.handle.toolTip = (widgetRoot?.toolTip).map { $0 + "\n" + L("Drag to move the line") } ?? L("Drag to move the line")
    }

    @objc func moreClicked() {
        noteActivity()
        hover.showMenu(makeMenu([]), hover.moreButton)
    }

    private func panelDragBegan() {
        hover.drag = (widget.frame.origin, detail.frame.origin)
        dragging = true
        cancelDwell()
        cancelHide()
    }

    private func panelDragMoved(_ dx: CGFloat, _ dy: CGFloat) {
        guard let from = hover.drag else { return }
        widget.setFrameOrigin(NSPoint(x: from.line.x + dx, y: from.line.y + dy))
        detail.setFrameOrigin(NSPoint(x: from.panel.x + dx, y: from.panel.y + dy))
        positionBubble()
    }

    /// The line snaps to an edge as after its own drag, and the panel goes beside it.
    private func panelDragEnded(pointer: NSPoint) {
        hover.drag = nil
        dragging = false
        dropLine(pointer: pointer)
        hover.inside = linePassesThrough && lineHolds(pointer)
        positionDetail()
        positionBubble()
        hideIfPointerOutside()
    }

    // MARK: VoiceOver on the line

    /// VoiceOver's press opens the panel and keeps it open (it would close again with the pointer elsewhere).
    func openPanelFromAccessibility() {
        noteActivity()
        if overlay == nil { pinPanel(focusSearch: false) } else { showDetail() }
    }
}
