// T-Agent.app: recognising and selecting the text of a picture, on this Mac only (nothing is sent anywhere). On macOS 13 or newer
// with ImageAnalyzer support VisionKit's overlay gives the system's own selection; else Vision finds the lines, which are marked and
// selected by dragging over them. The line logic is pure and covered by --self-test. See main.swift.
import AppKit
import Vision
import VisionKit

// MARK: - Lines

/// One line of text and its place in the picture: 0 to 1 from the top left.
struct SnipLine: Equatable {
    var text: String
    var rect: CGRect
}

/// Top to bottom, left to right for lines on one row.
func snipReadingOrder(_ lines: [SnipLine]) -> [SnipLine] {
    lines.sorted { a, b in
        let row = min(a.rect.height, b.rect.height) * 0.5
        if abs(a.rect.midY - b.rect.midY) > row { return a.rect.midY < b.rect.midY }
        return a.rect.minX < b.rect.minX
    }
}

/// The lines a drag from `a` to `b` (0 to 1) takes: those the dragged rectangle touches; a click takes the line under it.
func snipSelectedLines(_ lines: [SnipLine], from a: CGPoint, to b: CGPoint) -> Set<Int> {
    let area = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: max(abs(a.x - b.x), 0.002), height: max(abs(a.y - b.y), 0.002))
    return Set(lines.indices.filter { lines[$0].rect.intersects(area) })
}

/// The text of the chosen lines (all of them when `chosen` is empty), in reading order.
func snipText(_ lines: [SnipLine], chosen: Set<Int> = []) -> String {
    lines.indices.filter { chosen.isEmpty || chosen.contains($0) }.map { lines[$0].text }.joined(separator: "\n")
}

// MARK: - Vision

/// The lines of the picture, in reading order; nil when recognition could not run. Blocks: call it off the main thread in the app.
func snipRecognise(_ image: CGImage) -> [SnipLine]? {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    do { try VNImageRequestHandler(cgImage: image, orientation: .up, options: [:]).perform([request]) } catch { return nil }
    let lines = (request.results ?? []).compactMap { observation -> SnipLine? in
        guard let best = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        return SnipLine(text: best.string, rect: CGRect(x: box.minX, y: 1 - box.maxY, width: box.width, height: box.height))
    }
    return snipReadingOrder(lines)
}

typealias SnipRecogniser = (CGImage, @escaping ([SnipLine]?) -> Void) -> Void

func snipBackgroundRecogniser() -> SnipRecogniser {
    return { image, done in
        DispatchQueue.global(qos: .userInitiated).async {
            let lines = snipRecognise(image)
            DispatchQueue.main.async { done(lines) }
        }
    }
}

enum SnipTextStatus: Equatable {
    case working
    case found(Int)
    case failed

    var label: String {
        switch self {
        case .working: return "Recognising text…"
        case .found(0): return "No text found"
        case .found(1): return "1 line found"
        case .found(let count): return "\(count) lines found"
        case .failed: return "Could not recognise text"
        }
    }
}

// MARK: - The view over the picture

/// Laid over the picture it reads, at the picture's size on screen.
final class SnipTextView: NSView {
    private(set) var lines: [SnipLine] = []
    private(set) var chosen: Set<Int> = []
    private(set) var status: SnipTextStatus = .working { didSet { onStatus(status) } }
    var onStatus: (SnipTextStatus) -> Void = { _ in }
    private var dragStart: CGPoint?
    private var systemText = ""
    private var systemView: NSView?

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    /// `system` picks VisionKit's overlay where the Mac supports it (never offscreen).
    func start(image: CGImage, system: Bool, recogniser: @escaping SnipRecogniser) {
        status = .working
        if system, #available(macOS 13.0, *), ImageAnalyzer.isSupported {
            startSystem(image)
            return
        }
        recogniser(image) { [weak self] found in
            guard let self = self else { return }
            self.lines = found ?? []
            self.status = found.map { .found($0.count) } ?? .failed
            self.needsDisplay = true
        }
    }

    @available(macOS 13.0, *)
    private func startSystem(_ image: CGImage) {
        let overlay = ImageAnalysisOverlayView(frame: bounds)
        overlay.autoresizingMask = [.width, .height]
        overlay.preferredInteractionTypes = [.textSelection, .dataDetectors]
        addSubview(overlay)
        systemView = overlay
        Task { @MainActor [weak self, weak overlay] in
            do {
                let analysis = try await ImageAnalyzer().analyze(image, orientation: .up, configuration: ImageAnalyzer.Configuration([.text]))
                guard let self = self, let overlay = overlay else { return }
                overlay.analysis = analysis
                self.systemText = analysis.transcript
                self.status = .found(analysis.transcript.split(whereSeparator: { $0.isNewline }).count)
            } catch {
                self?.status = .failed
            }
        }
    }

    var allText: String { systemView != nil ? systemText : snipText(lines) }

    /// The chosen lines of the marked mode; nil when nothing is chosen or the system's overlay does the selection.
    var chosenText: String? { chosen.isEmpty ? nil : snipText(lines, chosen: chosen) }

    func choose(_ set: Set<Int>) {
        chosen = set
        needsDisplay = true
    }

    private func unit(_ event: NSEvent) -> CGPoint {
        let point = convert(event.locationInWindow, from: nil)
        return CGPoint(x: point.x / max(bounds.width, 1), y: point.y / max(bounds.height, 1))
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        dragStart = unit(event)
        choose(snipSelectedLines(lines, from: unit(event), to: unit(event)))
    }

    override func mouseDragged(with event: NSEvent) {
        if let start = dragStart { choose(snipSelectedLines(lines, from: start, to: unit(event))) }
    }

    override func mouseUp(with event: NSEvent) { dragStart = nil }

    override func draw(_ dirtyRect: NSRect) {
        if systemView != nil { return }
        for (index, line) in lines.enumerated() {
            let box = CGRect(x: line.rect.minX * bounds.width, y: line.rect.minY * bounds.height,
                             width: line.rect.width * bounds.width, height: line.rect.height * bounds.height).insetBy(dx: -2, dy: -1)
            let path = NSBezierPath(roundedRect: box, xRadius: 2, yRadius: 2)
            NSColor(srgbRed: 0.13, green: 0.59, blue: 0.95, alpha: chosen.contains(index) ? 0.42 : 0.16).setFill()
            path.fill()
            NSColor(srgbRed: 0.13, green: 0.59, blue: 0.95, alpha: chosen.contains(index) ? 1 : 0.6).setStroke()
            path.stroke()
        }
    }
}
