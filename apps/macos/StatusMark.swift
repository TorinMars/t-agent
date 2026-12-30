// The menu bar marks of T-Agent.app and T-Input: 18 x 18 template images, so macOS colours them for a dark and a light menu
// bar. This file is the same in apps/macos and apps/input-macos/Sources/TInput (test/input-app.test.js).
import AppKit

/// The rounded outline square every mark stands in, with what `inside` draws.
func framedStatusImage(_ inside: @escaping () -> Void) -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
        NSColor.black.setStroke()
        let frame = NSBezierPath(roundedRect: NSRect(x: 2.25, y: 2.25, width: 13.5, height: 13.5), xRadius: 3.5, yRadius: 3.5)
        frame.lineWidth = 1.5
        frame.stroke()
        inside()
        return true
    }
    image.isTemplate = true
    return image
}

/// The mark while T-Input is the selected input source: U+4E2D while it types Chinese, "A" while it types English.
func modeStatusImage(chinese: Bool) -> NSImage {
    framedStatusImage {
        let size: CGFloat = chinese ? 9.5 : 10.5
        let font = (chinese ? NSFont(name: "PingFangSC-Semibold", size: size) : nil) ?? NSFont.systemFont(ofSize: size, weight: .semibold)
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: chinese ? "\u{4E2D}" : "A",
                                                                       attributes: [.font: font, .foregroundColor: NSColor.black]))
        // Centred by the ink, not by the line's height.
        context.textPosition = .zero
        let ink = CTLineGetImageBounds(line, context)
        context.textPosition = CGPoint(x: 9 - ink.midX, y: 9 - ink.midY)
        CTLineDraw(line, context)
    }
}
