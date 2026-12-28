// T-Agent.app: the pictures of the screenshot tools: the drawings on a capture as objects (with undo and redo), how they are drawn,
// and the finished picture at pixel size. Pure CoreGraphics, covered by --self-test. Points are the overlay's: flipped, in points;
// a picture has `scale` pixels per point. See main.swift.
import AppKit

// MARK: - Picture

/// A picture and how many of its pixels make one point (2 on a Retina display).
struct SnipImage {
    var cg: CGImage
    var scale: CGFloat
    var pointSize: CGSize { CGSize(width: CGFloat(cg.width) / max(scale, 0.01), height: CGFloat(cg.height) / max(scale, 0.01)) }
}

func snipBitmap(width: Int, height: Int) -> CGContext? {
    CGContext(data: nil, width: max(width, 1), height: max(height, 1), bitsPerComponent: 8, bytesPerRow: 0,
              space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
}

/// PNG with the point size recorded, so a Retina picture opens at its own size.
func snipPNG(_ image: SnipImage) -> Data? {
    let rep = NSBitmapImageRep(cgImage: image.cg)
    rep.size = image.pointSize
    return rep.representation(using: .png, properties: [:])
}

/// The colour of one pixel (x, y from the top left), in sRGB.
func snipPixel(_ image: CGImage, x: Int, y: Int) -> (red: UInt8, green: UInt8, blue: UInt8)? {
    guard x >= 0, y >= 0, x < image.width, y < image.height, let part = image.cropping(to: CGRect(x: x, y: y, width: 1, height: 1)),
          let context = snipBitmap(width: 1, height: 1) else { return nil }
    context.interpolationQuality = .none
    context.draw(part, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    guard let data = context.data else { return nil }
    let bytes = data.bindMemory(to: UInt8.self, capacity: 4)
    return (bytes[0], bytes[1], bytes[2])
}

/// Draws a picture upright into a flipped context.
func snipDraw(_ image: CGImage, in rect: CGRect, context: CGContext) {
    context.saveGState()
    context.translateBy(x: rect.minX, y: rect.maxY)
    context.scaleBy(x: 1, y: -1)
    context.draw(image, in: CGRect(origin: .zero, size: rect.size))
    context.restoreGState()
}

// MARK: - Drawings

enum SnipTool: CaseIterable {
    case rectangle, ellipse, arrow, pen, highlighter, mosaic, text, step

    var title: String {
        switch self {
        case .rectangle: return "Rectangle"
        case .ellipse: return "Ellipse"
        case .arrow: return "Arrow"
        case .pen: return "Pen"
        case .highlighter: return "Highlighter"
        case .mosaic: return "Mosaic"
        case .text: return "Text"
        case .step: return "Numbered step"
        }
    }

    var symbol: String {
        switch self {
        case .rectangle: return "rectangle"
        case .ellipse: return "circle"
        case .arrow: return "arrow.up.right"
        case .pen: return "pencil"
        case .highlighter: return "highlighter"
        case .mosaic: return "square.grid.3x3.fill"
        case .text: return "textformat"
        case .step: return "1.circle"
        }
    }
}

let snipColors: [(name: String, color: NSColor)] = [
    ("Red", NSColor(srgbRed: 0.957, green: 0.263, blue: 0.212, alpha: 1)),
    ("Yellow", NSColor(srgbRed: 1.0, green: 0.792, blue: 0.157, alpha: 1)),
    ("Green", NSColor(srgbRed: 0.263, green: 0.627, blue: 0.278, alpha: 1)),
    ("Blue", NSColor(srgbRed: 0.129, green: 0.588, blue: 0.953, alpha: 1)),
    ("Black", NSColor(srgbRed: 0.07, green: 0.07, blue: 0.07, alpha: 1)),
    ("White", NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)),
]

/// The three widths: line width, text size and step diameter in points.
let snipWidths: [(name: String, line: CGFloat, text: CGFloat, step: CGFloat)] = [
    ("Thin", 2, 14, 20), ("Medium", 4, 18, 24), ("Thick", 8, 24, 32),
]

struct SnipShape: Equatable {
    var tool: SnipTool
    var color: Int
    var width: Int
    /// Two points (from, to) for rectangle, ellipse, arrow and mosaic; the path for pen and highlighter; one point for text and step.
    var points: [CGPoint]
    var text: String = ""
    var number: Int = 0

    var frame: CGRect {
        guard let first = points.first, let last = points.last else { return .zero }
        return CGRect(x: min(first.x, last.x), y: min(first.y, last.y), width: abs(first.x - last.x), height: abs(first.y - last.y))
    }

    /// Too small to be meant (a click with a drag tool).
    var isEmpty: Bool {
        switch tool {
        case .text: return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .step: return points.isEmpty
        case .pen, .highlighter: return points.count < 2
        case .arrow: return max(frame.width, frame.height) < 4
        case .rectangle, .ellipse, .mosaic: return frame.width < 3 && frame.height < 3
        }
    }
}

/// The drawings of one capture: the last one can be undone and brought back.
struct SnipDocument: Equatable {
    private(set) var shapes: [SnipShape] = []
    private(set) var undone: [SnipShape] = []

    var canUndo: Bool { !shapes.isEmpty }
    var canRedo: Bool { !undone.isEmpty }
    var nextStepNumber: Int { (shapes.filter { $0.tool == .step }.map { $0.number }.max() ?? 0) + 1 }

    mutating func add(_ shape: SnipShape) {
        guard !shape.isEmpty else { return }
        shapes.append(shape)
        undone = []
    }
    mutating func undo() { if let last = shapes.popLast() { undone.append(last) } }
    mutating func redo() { if let last = undone.popLast() { shapes.append(last) } }
}

// MARK: - Drawing them

private func arrowPath(from start: CGPoint, to end: CGPoint, line: CGFloat) -> (shaft: CGPath, head: CGPath) {
    let angle = atan2(end.y - start.y, end.x - start.x)
    let length = max(10, line * 4)
    let spread = CGFloat.pi / 7
    let a = CGPoint(x: end.x - length * cos(angle - spread), y: end.y - length * sin(angle - spread))
    let b = CGPoint(x: end.x - length * cos(angle + spread), y: end.y - length * sin(angle + spread))
    let shaft = CGMutablePath()
    shaft.move(to: start)
    shaft.addLine(to: CGPoint(x: end.x - length * 0.6 * cos(angle), y: end.y - length * 0.6 * sin(angle)))
    let head = CGMutablePath()
    head.move(to: end)
    head.addLine(to: a)
    head.addLine(to: b)
    head.closeSubpath()
    return (shaft, head)
}

/// The blocks of the base picture under `rect`, made coarse.
private func drawMosaic(_ rect: CGRect, base: SnipImage, context: CGContext) {
    let pixels = snipPixelRect(rect, scale: base.scale).intersection(CGRect(x: 0, y: 0, width: base.cg.width, height: base.cg.height))
    guard !pixels.isNull, pixels.width >= 1, pixels.height >= 1, let part = base.cg.cropping(to: pixels) else { return }
    let block = max(2, 10 * base.scale)
    let columns = Int((pixels.width / block).rounded(.up))
    let rows = Int((pixels.height / block).rounded(.up))
    guard let small = snipBitmap(width: columns, height: rows) else { return }
    small.interpolationQuality = .medium
    small.draw(part, in: CGRect(x: 0, y: 0, width: max(columns, 1), height: max(rows, 1)))
    guard let coarse = small.makeImage() else { return }
    context.saveGState()
    context.interpolationQuality = .none
    snipDraw(coarse, in: CGRect(x: pixels.minX / base.scale, y: pixels.minY / base.scale,
                                width: pixels.width / base.scale, height: pixels.height / base.scale), context: context)
    context.restoreGState()
}

/// Draws the shapes into a flipped context whose unit is one point of the overlay. `base` is the whole picture of the display.
func snipDrawShapes(_ shapes: [SnipShape], base: SnipImage, context: CGContext) {
    let graphics = NSGraphicsContext(cgContext: context, flipped: true)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = graphics
    for shape in shapes {
        context.saveGState()
        let color = snipColors[min(max(shape.color, 0), snipColors.count - 1)].color
        let width = snipWidths[min(max(shape.width, 0), snipWidths.count - 1)]
        context.setStrokeColor(color.cgColor)
        context.setFillColor(color.cgColor)
        context.setLineWidth(width.line)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        switch shape.tool {
        case .rectangle: context.stroke(shape.frame)
        case .ellipse: context.strokeEllipse(in: shape.frame)
        case .arrow:
            if let first = shape.points.first, let last = shape.points.last {
                let path = arrowPath(from: first, to: last, line: width.line)
                context.addPath(path.shaft)
                context.strokePath()
                context.addPath(path.head)
                context.fillPath()
            }
        case .pen, .highlighter:
            if let first = shape.points.first {
                if shape.tool == .highlighter {
                    context.setBlendMode(.multiply)
                    context.setStrokeColor(color.withAlphaComponent(0.45).cgColor)
                    context.setLineWidth(width.line * 4)
                    context.setLineCap(.butt)
                }
                context.move(to: first)
                shape.points.dropFirst().forEach { context.addLine(to: $0) }
                context.strokePath()
            }
        case .mosaic: drawMosaic(shape.frame, base: base, context: context)
        case .text:
            if let origin = shape.points.first {
                (shape.text as NSString).draw(at: origin, withAttributes: [.font: NSFont.systemFont(ofSize: width.text, weight: .semibold),
                                                                          .foregroundColor: color])
            }
        case .step:
            if let center = shape.points.first {
                let circle = CGRect(x: center.x - width.step / 2, y: center.y - width.step / 2, width: width.step, height: width.step)
                context.fillEllipse(in: circle)
                // Dark figures on the light colours.
                let dark = shape.color == 1 || shape.color == 5
                let label = "\(shape.number)" as NSString
                let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.monospacedDigitSystemFont(ofSize: width.step * 0.55, weight: .bold),
                                                                 .foregroundColor: dark ? NSColor.black : NSColor.white]
                let size = label.size(withAttributes: attributes)
                label.draw(at: CGPoint(x: center.x - size.width / 2, y: center.y - size.height / 2), withAttributes: attributes)
            }
        }
        context.restoreGState()
    }
    NSGraphicsContext.restoreGraphicsState()
}

/// The finished picture: the selection cut from the display's picture, at pixel size, with the drawings on it.
func snipRender(base: SnipImage, selection: CGRect, shapes: [SnipShape]) -> SnipImage? {
    let pixels = snipPixelRect(selection, scale: base.scale).intersection(CGRect(x: 0, y: 0, width: base.cg.width, height: base.cg.height))
    guard !pixels.isNull, pixels.width >= 1, pixels.height >= 1, let part = base.cg.cropping(to: pixels),
          let context = snipBitmap(width: Int(pixels.width), height: Int(pixels.height)) else { return nil }
    context.draw(part, in: CGRect(x: 0, y: 0, width: pixels.width, height: pixels.height))
    context.translateBy(x: 0, y: pixels.height)
    context.scaleBy(x: base.scale, y: -base.scale)
    context.translateBy(x: -pixels.minX / base.scale, y: -pixels.minY / base.scale)
    snipDrawShapes(shapes, base: base, context: context)
    guard let image = context.makeImage() else { return nil }
    return SnipImage(cg: image, scale: base.scale)
}
