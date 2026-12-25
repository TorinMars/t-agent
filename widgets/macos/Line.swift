// T-Attention desktop widget: the edge line, the window's resting form. What its three segments show, how it is drawn,
// and where it rests (only at the left or right edge of a display). See main.swift for the overview and the build.
import AppKit

// MARK: - The line's look

/// The numbers of the Android app's floating line (`LineLook` in core/BallLook.kt, "Look" in
/// docs/design/android-floating-ball.md), read as points: a bar 4 wide and 40 tall, 2 in from the screen's edge, three
/// segments of 12 with 2 between them (a fourth for updates makes it 54, still inside the box), a 1 dark outline just outside each. The window is the pointer's target, 16 x 64 (watched from outside while
/// clicks pass through it, LinePointer.swift).
enum LineMetrics {
    static let barWidth: CGFloat = 4
    static let barHeight: CGFloat = 40
    static let inset: CGFloat = 2
    static let segment: CGFloat = 12
    static let gap: CGFloat = 2
    static let radius: CGFloat = 2
    static let outline: CGFloat = 1
    static let boxWidth: CGFloat = 16
    static let boxHeight: CGFloat = 64

    static let fillAlpha: CGFloat = 0.85  // the light fill; a state's colour is opaque
    static let offTintAlpha: CGFloat = 0.55  // an off segment: the dark tint inside ...
    static let offLine: CGFloat = 1  // ... and a light line just inside its edge
    static let offLineAlpha: CGFloat = 0.65
    static let dash: [CGFloat] = [2, 1]  // that line while there is no list

    /// The box's fill: nothing to see, but not fully transparent, so the whole box takes the pointer when clicks do not
    /// pass through it.
    static let boxAlpha: CGFloat = 0.01
}

let lineLight = NSColor(srgbRed: 0xE3 / 255, green: 0xE8 / 255, blue: 0xF0 / 255, alpha: 1)
let lineDark = NSColor(srgbRed: 0x1C / 255, green: 0x22 / 255, blue: 0x29 / 255, alpha: 1)

/// How one segment is drawn: off, the light fill (open tasks), red (needs you), teal (agents running), blue (unread
/// updates, Part H), or unknown (there
/// is no list: the off look with a dashed line).
enum SegmentLook: Equatable {
    case off, open, needs, running, updates, unknown
}

/// The three numbers behind the line; nil while there is no list.
struct LineCounts: Equatable {
    var open: Int?
    var needs: Int?
    var running: Int
    var updates: Int?  // unread updates; nil while the tick has none (an older T-Agent): then three segments
}

/// The segments, top to bottom: unfinished tasks, needs you, running, and unread updates when there is a list of them.
func lineSegments(_ counts: LineCounts) -> [SegmentLook] {
    func look(_ value: Int?, _ on: SegmentLook) -> SegmentLook {
        guard let value = value else { return .unknown }
        return value > 0 ? on : .off
    }
    return [look(counts.open, .open), look(counts.needs, .needs), look(counts.running, .running)]
        + (counts.updates.map { [look($0, .updates)] } ?? [])
}

/// The tooltip and VoiceOver label of the line: "12 open · 6 need you · 1 running", with the exact numbers.
func lineSpeech(_ counts: LineCounts) -> String {
    func exact(_ value: Int?) -> String { value.map { String(max($0, 0)) } ?? "\u{2013}" }
    let text = L("{1} open · {2} need you · {3} running", exact(counts.open), exact(counts.needs), exact(counts.running))
    return counts.updates.map { text + " \u{00B7} " + ($0 == 1 ? L("1 new update") : L("{1} new updates", exact($0))) } ?? text
}

/// The segments' rectangles, top to bottom, in a box whose `edge` side is the screen's edge.
func lineSegmentRects(edge: LineEdge, in box: NSRect, count: Int = 3) -> [NSRect] {
    let x = edge == .left ? box.minX + LineMetrics.inset : box.maxX - LineMetrics.inset - LineMetrics.barWidth
    let top = box.midY + (CGFloat(count) * (LineMetrics.segment + LineMetrics.gap) - LineMetrics.gap) / 2
    return (0..<count).map { index in
        NSRect(x: x, y: top - LineMetrics.segment - CGFloat(index) * (LineMetrics.segment + LineMetrics.gap),
               width: LineMetrics.barWidth, height: LineMetrics.segment)
    }
}

/// Draws the segments as BallView.drawLine does: each filled in its look, then its own dark outline outside it.
func drawLineSegments(_ looks: [SegmentLook], edge: LineEdge, in box: NSRect) {
    for (look, rect) in zip(looks, lineSegmentRects(edge: edge, in: box, count: looks.count)) {
        let shape = NSBezierPath(roundedRect: rect, xRadius: LineMetrics.radius, yRadius: LineMetrics.radius)
        switch look {
        case .open: lineLight.withAlphaComponent(LineMetrics.fillAlpha).setFill()
        case .needs: NSColor.systemRed.setFill()
        case .running: toneColor("teal").setFill()
        case .updates: NSColor.systemBlue.setFill()
        case .off, .unknown: lineDark.withAlphaComponent(LineMetrics.offTintAlpha).setFill()
        }
        shape.fill()
        if look == .off || look == .unknown {
            let half = LineMetrics.offLine / 2
            let inner = NSBezierPath(roundedRect: rect.insetBy(dx: half, dy: half), xRadius: LineMetrics.radius - half,
                                     yRadius: LineMetrics.radius - half)
            inner.lineWidth = LineMetrics.offLine
            if look == .unknown { inner.setLineDash(LineMetrics.dash, count: LineMetrics.dash.count, phase: 0) }
            lineLight.withAlphaComponent(LineMetrics.offLineAlpha).setStroke()
            inner.stroke()
        }
        let grow = LineMetrics.outline / 2
        let outline = NSBezierPath(roundedRect: rect.insetBy(dx: -grow, dy: -grow), xRadius: LineMetrics.radius + grow,
                                   yRadius: LineMetrics.radius + grow)
        outline.lineWidth = LineMetrics.outline
        lineDark.setStroke()
        outline.stroke()
    }
}

/// The window's content: the line at the edge side of the box. It never moves or animates by itself.
final class LineView: NSView {
    private(set) var counts = LineCounts(open: nil, needs: nil, running: 0)
    var looks: [SegmentLook] { lineSegments(counts) }
    var edge = LineEdge.right { didSet { if edge != oldValue { needsDisplay = true } } }

    // The window's root view takes the presses (drag, hover, menu), when the window takes any.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func show(_ next: LineCounts) {
        guard next != counts else { return }
        counts = next
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(LineMetrics.boxAlpha).setFill()
        bounds.fill()
        drawLineSegments(looks, edge: edge, in: bounds)
    }
}

// MARK: - The line's place

enum LineEdge: String {
    case left, right
}

/// Where the line rests: the display (nil: the main one), the edge, and the height of its centre as a fraction of the
/// usable height, measured from the top (as the Android app keeps its line's home).
struct LinePlace: Equatable {
    var display: String?
    var edge: LineEdge
    var height: CGFloat
}

/// A display: its stable key (displayKey), its frame and its usable area (without the menu bar and the Dock).
struct LineScreen {
    let key: String
    let frame: NSRect
    let visible: NSRect
}

/// The connected displays, the main one (with the menu bar at the origin) first.
func connectedLineScreens() -> [LineScreen] {
    NSScreen.screens.map { LineScreen(key: displayKey(of: $0), frame: $0.frame, visible: $0.visibleFrame) }
}

/// The display the place is shown on: its own when connected, else the main one. The stored place is not rewritten, so
/// the line goes back when that display does.
func lineScreen(_ place: LinePlace, in screens: [LineScreen]) -> LineScreen? {
    screens.first { $0.key == place.display } ?? screens.first
}

/// The window's frame: at the edge of the usable area, centred on the place's height, inside it from top to bottom.
func lineFrame(_ place: LinePlace, in visible: NSRect) -> NSRect {
    let x = place.edge == .left ? visible.minX : visible.maxX - LineMetrics.boxWidth
    let centre = visible.maxY - place.height * visible.height
    let y = min(max(centre - LineMetrics.boxHeight / 2, visible.minY), max(visible.minY, visible.maxY - LineMetrics.boxHeight))
    return NSRect(x: x, y: y.rounded(), width: LineMetrics.boxWidth, height: LineMetrics.boxHeight)
}

/// The fraction for a centre at `y`, kept where the whole box fits.
func lineHeight(centreY y: CGFloat, in visible: NSRect) -> CGFloat {
    guard visible.height > 0 else { return 0 }
    let half = min(LineMetrics.boxHeight, visible.height) / 2
    let centre = min(max(y, visible.minY + half), visible.maxY - half)
    return (visible.maxY - centre) / visible.height
}

/// The place for a drag released with the pointer at `pointer` and the window's centre at `centreY`: the nearer of the
/// left and right edge of the display the pointer is on, at the released height. Never the top, the bottom or in between.
func droppedPlace(pointer: NSPoint, centreY: CGFloat, screens: [LineScreen]) -> LinePlace? {
    func distance(_ rect: NSRect) -> CGFloat {
        hypot(max(rect.minX - pointer.x, 0, pointer.x - rect.maxX), max(rect.minY - pointer.y, 0, pointer.y - rect.maxY))
    }
    guard let screen = screens.min(by: { distance($0.frame) < distance($1.frame) }) else { return nil }
    return LinePlace(display: screen.key, edge: pointer.x < screen.visible.midX ? .left : .right,
                     height: lineHeight(centreY: centreY, in: screen.visible))
}

/// Before any drag: the right edge, 16 pt under the top; without a stored place (--no-persist) the left edge, 16 pt
/// over the bottom.
func defaultLinePlace(persist: Bool, screens: [LineScreen]) -> LinePlace {
    let visible = screens.first?.visible ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
    let half = LineMetrics.boxHeight / 2
    let centre = persist ? visible.maxY - 16 - half : visible.minY + 16 + half
    return LinePlace(display: nil, edge: persist ? .right : .left, height: lineHeight(centreY: centre, in: visible))
}

/// Where the place is kept; UserDefaults, or a stand-in for --self-test.
protocol PlaceStore: AnyObject {
    func object(forKey key: String) -> Any?
    func set(_ value: Any?, forKey key: String)
    func removeObject(forKey key: String)
}

extension UserDefaults: PlaceStore {}

/// The keys of the free position of the window up to v2.330 (a 32 x 90 capsule).
let oldPlaceKeys = ["display_positions", "display_last", "x", "y"]

func saveLinePlace(_ place: LinePlace, to store: PlaceStore) {
    if let display = place.display { store.set(display, forKey: "line_display") } else { store.removeObject(forKey: "line_display") }
    store.set(place.edge.rawValue, forKey: "line_edge")
    store.set(Double(place.height), forKey: "line_y")
}

/// The stored place. A free position of the capsule is turned into one on the first read, then removed.
func loadLinePlace(from store: PlaceStore, screens: [LineScreen]) -> LinePlace? {
    if let edge = (store.object(forKey: "line_edge") as? String).flatMap({ LineEdge(rawValue: $0) }),
       let height = (store.object(forKey: "line_y") as? NSNumber)?.doubleValue {
        return LinePlace(display: store.object(forKey: "line_display") as? String, edge: edge, height: CGFloat(min(max(height, 0), 1)))
    }
    guard let place = migratedLinePlace(store, screens: screens) else { return nil }
    saveLinePlace(place, to: store)
    oldPlaceKeys.forEach { store.removeObject(forKey: $0) }
    return place
}

/// The capsule's free position as a line: the nearer edge of its display, at the same height. It was saved for each
/// display as fractions of the room left beside the capsule (the one of the last drag counts), before that as `x`, `y`.
func migratedLinePlace(_ store: PlaceStore, screens: [LineScreen]) -> LinePlace? {
    let old = NSSize(width: 32, height: 90)
    let spots = (store.object(forKey: "display_positions") as? [String: [String: Double]]) ?? [:]
    let last = store.object(forKey: "display_last") as? String
    let key = [last].compactMap { $0 }.first { spots[$0] != nil } ?? screens.map { $0.key }.first { spots[$0] != nil }
    if let key = key, let spot = spots[key], let x = spot["x"], let y = spot["y"],
       let screen = screens.first(where: { $0.key == key }) ?? screens.first {
        let centre = screen.visible.minY + CGFloat(y) * max(screen.visible.height - old.height, 0) + old.height / 2
        return LinePlace(display: key, edge: x < 0.5 ? .left : .right, height: lineHeight(centreY: centre, in: screen.visible))
    }
    guard let x = (store.object(forKey: "x") as? NSNumber)?.doubleValue,
          let y = (store.object(forKey: "y") as? NSNumber)?.doubleValue else { return nil }
    let rect = NSRect(origin: NSPoint(x: x, y: y), size: old)
    return droppedPlace(pointer: NSPoint(x: rect.midX, y: rect.midY), centreY: rect.midY, screens: screens)
}

/// The panel beside the line, on the side toward the middle of the screen, its top level with the window's top, inside
/// the usable area with screenMargin to spare.
func detailFrame(height: CGFloat, line: NSRect, visible: NSRect) -> NSRect {
    var x = line.midX > visible.midX ? line.minX - panelGap - detailWidth : line.maxX + panelGap
    x = max(visible.minX + screenMargin, min(x, visible.maxX - screenMargin - detailWidth))
    var y = line.maxY - height
    y = max(visible.minY + screenMargin, min(y, visible.maxY - screenMargin - height))
    return NSRect(x: x, y: y, width: detailWidth, height: height)
}

// MARK: - The line on the controller

extension WidgetController {
    /// The display the window is on now (while it is dragged too), else the main one.
    func lineVisibleFrame() -> NSRect {
        let screens = lineScreens()
        let centre = NSPoint(x: widget.frame.midX, y: widget.frame.midY)
        return (screens.first { $0.frame.contains(centre) } ?? screens.first)?.visible ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
    }

    /// Reads the stored place (or the default one) and puts the line there.
    func restoreLine() {
        let screens = lineScreens()
        let stored = options.persistPosition ? loadLinePlace(from: placeStore, screens: screens) : nil
        linePlace = stored ?? defaultLinePlace(persist: options.persistPosition, screens: screens)
        placeLine()
    }

    /// Puts the window at its place on the displays as they are now.
    func placeLine() {
        let screens = lineScreens()
        let place = linePlace ?? defaultLinePlace(persist: options.persistPosition, screens: screens)
        guard let screen = lineScreen(place, in: screens) else { return }
        lineView.edge = place.edge
        widget.setFrame(lineFrame(place, in: screen.visible), display: !options.offscreen)
    }

    /// The end of a drag: the line goes to the nearer edge and that place is kept.
    func dropLine(pointer: NSPoint) {
        if let place = droppedPlace(pointer: pointer, centreY: widget.frame.midY, screens: lineScreens()) {
            linePlace = place
            if options.persistPosition { saveLinePlace(place, to: placeStore) }
        }
        placeLine()
    }

    /// Whether the pointer is over the window; the screen's last point counts too.
    func lineHolds(_ mouse: NSPoint) -> Bool { widget.frame.insetBy(dx: -1, dy: -1).contains(mouse) }
}
