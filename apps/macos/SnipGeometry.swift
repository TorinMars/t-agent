// T-Agent.app: the pure geometry of the screenshot tools: the selection and its handles, where the toolbar, the size badge and the
// magnifier go, which window a click takes, the limits of a pinned picture and the colour text. No window, no screen: covered by
// --self-test. Overlay coordinates are flipped (y grows downwards, origin at the top left of one display). See main.swift and
// docs/design/mac-screenshot.md.
import AppKit

// MARK: - Selection

let snipHandleRadius: CGFloat = 6

enum SnipHandle: CaseIterable {
    case topLeft, top, topRight, right, bottomRight, bottom, bottomLeft, left

    func point(in rect: CGRect) -> CGPoint {
        switch self {
        case .topLeft: return CGPoint(x: rect.minX, y: rect.minY)
        case .top: return CGPoint(x: rect.midX, y: rect.minY)
        case .topRight: return CGPoint(x: rect.maxX, y: rect.minY)
        case .right: return CGPoint(x: rect.maxX, y: rect.midY)
        case .bottomRight: return CGPoint(x: rect.maxX, y: rect.maxY)
        case .bottom: return CGPoint(x: rect.midX, y: rect.maxY)
        case .bottomLeft: return CGPoint(x: rect.minX, y: rect.maxY)
        case .left: return CGPoint(x: rect.minX, y: rect.midY)
        }
    }
}

/// The handle under `point`, the corners first.
func snipHandle(at point: CGPoint, of rect: CGRect) -> SnipHandle? {
    let order: [SnipHandle] = [.topLeft, .topRight, .bottomRight, .bottomLeft, .top, .right, .bottom, .left]
    return order.first { handle in
        let center = handle.point(in: rect)
        return abs(point.x - center.x) <= snipHandleRadius && abs(point.y - center.y) <= snipHandleRadius
    }
}

/// How far each side of the selection's border takes a drag that moves it.
let snipBorderBand: CGFloat = 6

/// What is under the pointer: a handle first, then the border between the handles, then the inside.
enum SnipHit: Equatable {
    case handle(SnipHandle), border, inside, outside
}

func snipHit(at point: CGPoint, of rect: CGRect) -> SnipHit {
    if let handle = snipHandle(at: point, of: rect) { return .handle(handle) }
    let band = snipBorderBand
    // A selection narrower than two bands has no inner part: all of it is border.
    if rect.insetBy(dx: -band, dy: -band).contains(point) && !rect.insetBy(dx: band, dy: band).contains(point) { return .border }
    return rect.contains(point) ? .inside : .outside
}

enum SnipCursor: Equatable {
    case crosshair, openHand, closedHand, resizeLeftRight, resizeUpDown, resizeFalling, resizeRising
}

/// The cursor of a handle: "falling" is the diagonal from the top left to the bottom right, "rising" the other one.
func snipCursor(for handle: SnipHandle) -> SnipCursor {
    switch handle {
    case .left, .right: return .resizeLeftRight
    case .top, .bottom: return .resizeUpDown
    case .topLeft, .bottomRight: return .resizeFalling
    case .topRight, .bottomLeft: return .resizeRising
    }
}

/// The cursor over the overlay while no button is down.
func snipHoverCursor(at point: CGPoint, selection: CGRect?) -> SnipCursor {
    guard let selection = selection else { return .crosshair }
    switch snipHit(at: point, of: selection) {
    case .handle(let handle): return snipCursor(for: handle)
    case .border: return .openHand
    case .inside, .outside: return .crosshair
    }
}

// MARK: - Text field

let snipTextFieldMinimum: CGFloat = 24

/// The field of a text that starts at `point`, `content` wide: at least the minimum, never outside the selection.
func snipTextFieldFrame(at point: CGPoint, content: CGFloat, height: CGFloat, in selection: CGRect) -> CGRect {
    let minimum = min(snipTextFieldMinimum, selection.width)
    let x = min(max(point.x, selection.minX), selection.maxX - minimum)
    let y = max(selection.minY, min(point.y, selection.maxY - height))
    return CGRect(x: x, y: y, width: min(max(minimum, content.rounded(.up)), selection.maxX - x), height: height)
}

func snipClamp(_ point: CGPoint, to bounds: CGRect) -> CGPoint {
    CGPoint(x: min(max(point.x, bounds.minX), bounds.maxX), y: min(max(point.y, bounds.minY), bounds.maxY))
}

/// The rectangle of a drag from `a` to `b`, in whole points, inside `bounds`.
func snipRect(from a: CGPoint, to b: CGPoint, in bounds: CGRect) -> CGRect {
    let start = snipClamp(a, to: bounds)
    let end = snipClamp(b, to: bounds)
    let x = min(start.x, end.x).rounded()
    let y = min(start.y, end.y).rounded()
    return CGRect(x: x, y: y, width: max(start.x, end.x).rounded() - x, height: max(start.y, end.y).rounded() - y)
}

/// The selection with `handle` dragged to `point`. A side may cross the opposite one; the result is never outside `bounds`.
func snipResize(_ rect: CGRect, handle: SnipHandle, to point: CGPoint, in bounds: CGRect) -> CGRect {
    var left = rect.minX, right = rect.maxX, top = rect.minY, bottom = rect.maxY
    switch handle {
    case .topLeft: left = point.x; top = point.y
    case .top: top = point.y
    case .topRight: right = point.x; top = point.y
    case .right: right = point.x
    case .bottomRight: right = point.x; bottom = point.y
    case .bottom: bottom = point.y
    case .bottomLeft: left = point.x; bottom = point.y
    case .left: left = point.x
    }
    return snipRect(from: CGPoint(x: left, y: top), to: CGPoint(x: right, y: bottom), in: bounds)
}

/// The selection moved by (dx, dy), kept whole inside `bounds`.
func snipMove(_ rect: CGRect, dx: CGFloat, dy: CGFloat, in bounds: CGRect) -> CGRect {
    var moved = rect.offsetBy(dx: dx, dy: dy)
    moved.origin.x = min(max(moved.origin.x, bounds.minX), bounds.maxX - rect.width)
    moved.origin.y = min(max(moved.origin.y, bounds.minY), bounds.maxY - rect.height)
    return moved
}

// MARK: - Placement

struct SnipToolbarPlacement: Equatable {
    enum Side: Equatable { case below, above, inside }
    var side: Side
    var main: CGRect
    var options: CGRect?
}

/// The toolbar under the selection; above it when there is no room below; inside it when there is no room at all. It is never off
/// the screen. The second row (colours and widths) is further from the selection than the main row.
func snipToolbarPlacement(selection: CGRect, bounds: CGRect, main: CGSize, options: CGSize?) -> SnipToolbarPlacement {
    let gap: CGFloat = 8, rowGap: CGFloat = 4, edge: CGFloat = 4
    let total = main.height + (options.map { $0.height + rowGap } ?? 0)
    let width = max(main.width, options?.width ?? 0)
    let x = max(bounds.minX + edge, min(selection.maxX - width, bounds.maxX - width - edge))
    let side: SnipToolbarPlacement.Side
    var top: CGFloat
    if selection.maxY + gap + total <= bounds.maxY {
        side = .below
        top = selection.maxY + gap
    } else if selection.minY - gap - total >= bounds.minY {
        side = .above
        top = selection.minY - gap - total
    } else {
        side = .inside
        top = max(bounds.minY + edge, min(selection.maxY, bounds.maxY) - gap - total)
    }
    let mainY = side == .below ? top : top + total - main.height
    let mainRect = CGRect(x: x + width - main.width, y: mainY, width: main.width, height: main.height)
    let optionsRect = options.map { size -> CGRect in
        CGRect(x: x + width - size.width, y: side == .below ? mainRect.maxY + rowGap : top, width: size.width, height: size.height)
    }
    return SnipToolbarPlacement(side: side, main: mainRect, options: optionsRect)
}

/// The size badge: above the selection's top left corner, inside it when there is no room; never off the screen.
func snipBadgeFrame(selection: CGRect, size: CGSize, bounds: CGRect) -> CGRect {
    var y = selection.minY - size.height - 4
    if y < bounds.minY { y = selection.minY + 4 }
    let x = max(bounds.minX, min(selection.minX, bounds.maxX - size.width))
    return CGRect(x: x, y: y, width: size.width, height: size.height)
}

/// The magnifier: below and right of the pointer, on the other side near an edge.
func snipMagnifierFrame(pointer: CGPoint, size: CGSize, bounds: CGRect) -> CGRect {
    let offset: CGFloat = 16
    var x = pointer.x + offset
    var y = pointer.y + offset
    if x + size.width > bounds.maxX { x = pointer.x - offset - size.width }
    if y + size.height > bounds.maxY { y = pointer.y - offset - size.height }
    return CGRect(x: max(bounds.minX, x), y: max(bounds.minY, y), width: size.width, height: size.height)
}

/// The size of the selection in pixels of the picture.
func snipPixelRect(_ rect: CGRect, scale: CGFloat) -> CGRect {
    let x = (rect.minX * scale).rounded()
    let y = (rect.minY * scale).rounded()
    return CGRect(x: x, y: y, width: (rect.maxX * scale).rounded() - x, height: (rect.maxY * scale).rounded() - y)
}

// MARK: - Window picking

/// One window of CGWindowListCopyWindowInfo, in global display coordinates (origin at the top left of the main display).
struct SnipWindowInfo: Equatable {
    var bounds: CGRect
    var layer: Int
    var alpha: Double
    var owner: String
}

/// The windows a click can take on the display `display`, front to back, in that display's coordinates. Ordinary and floating
/// windows only (the menu bar, the Dock and the system's full-screen layers are higher), visible and not tiny.
func snipPickableWindows(_ windows: [SnipWindowInfo], display: CGRect) -> [CGRect] {
    windows.compactMap { info in
        guard info.layer >= 0, info.layer <= 8, info.alpha > 0.05, info.owner != "Window Server" else { return nil }
        let part = info.bounds.intersection(display)
        guard !part.isNull, part.width >= 24, part.height >= 24 else { return nil }
        return part.offsetBy(dx: -display.minX, dy: -display.minY)
    }
}

func snipWindow(at point: CGPoint, in windows: [CGRect]) -> CGRect? {
    windows.first { $0.contains(point) }
}

// MARK: - Pins

let snipZoomRange: ClosedRange<CGFloat> = 0.1...5
let snipOpacityRange: ClosedRange<CGFloat> = 0.2...1

/// Zoom after one scroll event: a wheel notch is 10%, a trackpad's precise points are 0.5% each.
func snipZoom(_ zoom: CGFloat, scroll: CGFloat, precise: Bool) -> CGFloat {
    guard scroll != 0 else { return zoom }
    let factor = precise ? pow(1.005, scroll) : pow(1.1, scroll > 0 ? 1 : -1)
    let next = min(max(zoom * factor, snipZoomRange.lowerBound), snipZoomRange.upperBound)
    return abs(next - 1) < 0.02 ? 1 : next
}

func snipOpacity(_ opacity: CGFloat, scroll: CGFloat, precise: Bool) -> CGFloat {
    guard scroll != 0 else { return opacity }
    let step = precise ? scroll * 0.004 : (scroll > 0 ? 0.1 : -0.1)
    let next = min(max(opacity + step, snipOpacityRange.lowerBound), snipOpacityRange.upperBound)
    return (next * 100).rounded() / 100
}

/// The frame of a pin zoomed from `frame` (screen coordinates) so that the point of the picture under `anchor` stays there.
func snipZoomedFrame(_ frame: CGRect, size: CGSize, anchor: CGPoint) -> CGRect {
    guard frame.width > 0, frame.height > 0 else { return CGRect(origin: frame.origin, size: size) }
    let x = anchor.x - (anchor.x - frame.minX) * size.width / frame.width
    let y = anchor.y - (anchor.y - frame.minY) * size.height / frame.height
    return CGRect(x: x.rounded(), y: y.rounded(), width: size.width.rounded(), height: size.height.rounded())
}

/// Where a pin that has no place of its own goes: the middle of the screen, and the zoom that makes it fit.
func snipCenteredPin(size: CGSize, screen: CGRect) -> (zoom: CGFloat, frame: CGRect) {
    let fit = min(1, screen.width * 0.9 / max(size.width, 1), screen.height * 0.9 / max(size.height, 1))
    let zoom = max(snipZoomRange.lowerBound, fit)
    let shown = CGSize(width: (size.width * zoom).rounded(), height: (size.height * zoom).rounded())
    return (zoom, CGRect(x: (screen.midX - shown.width / 2).rounded(), y: (screen.midY - shown.height / 2).rounded(),
                         width: shown.width, height: shown.height))
}

/// A rectangle of an overlay (flipped, origin at the display's top left) in screen coordinates of AppKit (origin bottom left).
func snipScreenFrame(_ rect: CGRect, display: CGRect) -> CGRect {
    CGRect(x: display.minX + rect.minX, y: display.maxY - rect.maxY, width: rect.width, height: rect.height)
}

// MARK: - Colour text

func snipHex(red: UInt8, green: UInt8, blue: UInt8) -> String {
    String(format: "#%02X%02X%02X", red, green, blue)
}
