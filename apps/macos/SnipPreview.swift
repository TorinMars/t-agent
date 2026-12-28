// T-Agent.app: `--snip-preview <dir>`: draws the screenshot tools offscreen into PNG files, from a made-up picture of a desktop it
// draws itself. No window, no permission, no picture of the real screen. The text mode uses real Vision recognition on the made-up
// picture. See main.swift and docs/design/mac-screenshot.md.
import AppKit
import Carbon

// MARK: - A made-up desktop

let snipPreviewSize = CGSize(width: 960, height: 600)
let snipPreviewWindow = CGRect(x: 120, y: 96, width: 560, height: 336)
/// "Screenshot text recognition" in Chinese.
let snipPreviewChinese = "\u{622A}\u{56FE}\u{6587}\u{5B57}\u{8BC6}\u{522B}"
let snipPreviewLines = ["Quarterly report 2026", "Revenue grew by 18 percent this year.", snipPreviewChinese, "Password: correct horse battery"]

/// The made-up picture at `scale` pixels per point.
func snipPreviewPicture(scale: CGFloat = 2) -> SnipImage {
    let size = snipPreviewSize
    let context = snipBitmap(width: Int(size.width * scale), height: Int(size.height * scale))!
    context.translateBy(x: 0, y: size.height * scale)
    context.scaleBy(x: scale, y: -scale)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
    func fill(_ rect: CGRect, _ color: NSColor, radius: CGFloat = 0) {
        color.setFill()
        NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
    }
    func text(_ value: String, _ x: CGFloat, _ y: CGFloat, _ points: CGFloat, _ color: NSColor, bold: Bool = false) {
        (value as NSString).draw(at: NSPoint(x: x, y: y), withAttributes: [
            .font: NSFont.systemFont(ofSize: points, weight: bold ? .bold : .regular), .foregroundColor: color])
    }
    NSGradient(starting: NSColor(srgbRed: 0.16, green: 0.33, blue: 0.52, alpha: 1), ending: NSColor(srgbRed: 0.45, green: 0.30, blue: 0.55, alpha: 1))!
        .draw(in: CGRect(origin: .zero, size: size), angle: 60)
    fill(CGRect(x: 0, y: 0, width: size.width, height: 24), NSColor(white: 0.95, alpha: 1))
    text("Finder    File    Edit    View", 16, 4, 12, .black)
    let window = snipPreviewWindow
    fill(window, NSColor.white, radius: 10)
    fill(CGRect(x: window.minX, y: window.minY, width: window.width, height: 32), NSColor(white: 0.9, alpha: 1), radius: 10)
    for (index, color) in [NSColor.systemRed, .systemYellow, .systemGreen].enumerated() {
        fill(CGRect(x: window.minX + 12 + CGFloat(index) * 20, y: window.minY + 10, width: 12, height: 12), color, radius: 6)
    }
    text("notes.txt", window.midX - 24, window.minY + 8, 13, .darkGray)
    text(snipPreviewLines[0], window.minX + 32, window.minY + 56, 26, .black, bold: true)
    text(snipPreviewLines[1], window.minX + 32, window.minY + 108, 17, .black)
    text(snipPreviewLines[2], window.minX + 32, window.minY + 148, 20, .black)
    text(snipPreviewLines[3], window.minX + 32, window.minY + 196, 16, .darkGray)
    for (index, height) in [40, 62, 54, 88].enumerated() {
        fill(CGRect(x: window.minX + 32 + CGFloat(index) * 48, y: window.maxY - 24 - CGFloat(height), width: 32, height: CGFloat(height)),
             NSColor(srgbRed: 0.13, green: 0.59, blue: 0.95, alpha: 1))
    }
    fill(CGRect(x: 720, y: 480, width: 180, height: 72), NSColor(white: 0.12, alpha: 0.9), radius: 8)
    text("Build finished", 736, 496, 13, .white, bold: true)
    text("All checks passed", 736, 520, 12, .lightGray)
    NSGraphicsContext.restoreGraphicsState()
    return SnipImage(cg: context.makeImage()!, scale: scale)
}

func snipPreviewShot(scale: CGFloat = 2) -> SnipShot {
    let frame = CGRect(origin: .zero, size: snipPreviewSize)
    return SnipShot(frame: frame, bounds: frame, image: snipPreviewPicture(scale: scale))
}

/// A view drawn into a bitmap at `scale`, without a window.
func snipSnapshot(_ view: NSView, scale: CGFloat = 2) -> CGImage? {
    let size = view.bounds.size
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    rep.size = size
    view.cacheDisplay(in: view.bounds, to: rep)
    return rep.cgImage
}

/// The overlay of the made-up desktop, ready to be set to a state.
func snipPreviewOverlay() -> SnipOverlayView {
    let shot = snipPreviewShot()
    let view = SnipOverlayView(shot: shot, windows: [snipPreviewWindow])
    view.systemText = false
    view.recogniser = { image, done in done(snipRecognise(image)) }
    return view
}

/// A made-up US layout: the preview and the self-test never ask the real one.
func snipPreviewCharacter(_ keyCode: UInt32) -> String? {
    let letters: [Int: String] = [kVK_ANSI_A: "a", kVK_ANSI_P: "p", kVK_ANSI_S: "s", kVK_ANSI_1: "1", kVK_ANSI_2: "2",
                                  kVK_ANSI_LeftBracket: "[", kVK_ANSI_Keypad1: "1"]
    return letters[Int(keyCode)]
}

private func previewShapes(_ view: SnipOverlayView) {
    let x = snipPreviewWindow.minX, y = snipPreviewWindow.minY
    func shape(_ tool: SnipTool, _ color: Int, _ points: [CGPoint], width: Int = 1, text: String = "", number: Int = 0) {
        view.add(SnipShape(tool: tool, color: color, width: width, points: points, text: text, number: number))
    }
    shape(.rectangle, 0, [CGPoint(x: x + 24, y: y + 52), CGPoint(x: x + 340, y: y + 92)])
    shape(.highlighter, 1, [CGPoint(x: x + 32, y: y + 120), CGPoint(x: x + 320, y: y + 120)])
    shape(.mosaic, 0, [CGPoint(x: x + 104, y: y + 194), CGPoint(x: x + 260, y: y + 218)])
    shape(.ellipse, 2, [CGPoint(x: x + 24, y: y + 228), CGPoint(x: x + 220, y: y + 322)], width: 0)
    shape(.arrow, 0, [CGPoint(x: x + 372, y: y + 264), CGPoint(x: x + 236, y: y + 274)])
    shape(.pen, 3, stride(from: 0, through: 120, by: 6).map { CGPoint(x: x + 232 + CGFloat($0), y: y + 306 + sin(CGFloat($0) / 10) * 8) })
    shape(.text, 0, [CGPoint(x: x + 382, y: y + 252)], text: "Up 18%")
    shape(.step, 3, [CGPoint(x: x + 372, y: y + 72)], number: 1)
    shape(.step, 3, [CGPoint(x: x + 372, y: y + 120)], number: 2)
}

/// Writes the pictures and the menu text into `directory`; returns the file names, or nil when one could not be written.
func writeSnipPreview(to directory: String) -> [String]? {
    let folder = URL(fileURLWithPath: directory, isDirectory: true)
    do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) } catch { return nil }
    var written: [String] = []
    var failed = false
    func write(_ name: String, _ data: Data?) {
        if let data = data, (try? data.write(to: folder.appendingPathComponent(name))) != nil { written.append(name) } else { failed = true }
    }
    func picture(_ name: String, _ view: NSView) {
        write(name, snipSnapshot(view).flatMap { snipPNG(SnipImage(cg: $0, scale: 2)) })
    }
    let selection = snipPreviewWindow

    let hover = snipPreviewOverlay()
    hover.point(at: CGPoint(x: selection.minX + 130, y: selection.minY + 72))
    picture("1-hover-window.png", hover)

    let selected = snipPreviewOverlay()
    selected.select(selection)
    picture("2-selection.png", selected)

    let drawn = snipPreviewOverlay()
    drawn.select(selection)
    previewShapes(drawn)
    picture("3-drawings.png", drawn)

    drawn.use(.arrow)
    drawn.paint(color: 0, width: 1)
    picture("4-colours.png", drawn)
    write("5-result.png", drawn.output().flatMap { snipPNG($0.image) })

    // No room below or above: the toolbar goes inside.
    let full = snipPreviewOverlay()
    full.select(full.bounds)
    full.use(.rectangle)
    picture("6-toolbar-inside.png", full)

    let cut = snipRender(base: snipPreviewShot().image, selection: selection.insetBy(dx: 16, dy: 40), shapes: [])!
    let pin = SnipPinView(image: cut)
    pin.focused = true
    pin.setZoom(0.8)
    picture("7-pin.png", pin)

    let text = snipPreviewOverlay()
    text.select(selection)
    text.beginTextMode()
    text.textView?.choose([1, 2])
    picture("8-text-mode.png", text)

    let pinText = SnipPinView(image: cut)
    pinText.systemText = false
    pinText.recogniser = { image, done in done(snipRecognise(image)) }
    pinText.toggleText()
    picture("9-pin-text.png", pinText)

    let keys = SnipShortcutView(keys: snipShortcuts(.standard), character: snipPreviewCharacter)
    picture("10-shortcuts.png", keys)
    let recording = SnipShortcutView(keys: [.capture: SnipShortcut(keyCode: UInt32(kVK_ANSI_A), modifiers: [.control, .command]),
                                            .pin: SnipShortcut(keyCode: UInt32(kVK_F3))], character: snipPreviewCharacter)
    recording.recorders[.togglePins]?.performClick(nil)
    _ = recording.press(keyCode: UInt16(kVK_ANSI_A), flags: [])
    picture("11-shortcuts-recording.png", recording)

    write("menu.txt", Data(snipPreviewMenus().utf8))
    write("recognised.txt", Data(((text.textView?.allText ?? "") + "\n").utf8))
    return failed ? nil : written
}

func snipPreviewMenus() -> String {
    let states: [(String, SnipMenuState)] = [
        ("Default, no pins", SnipMenuState()),
        ("Snipaste running", SnipMenuState(snipaste: true)),
        ("Another preset, two pins, one key taken", SnipMenuState(preset: .controlCommand, failed: ["Ctrl+Cmd+P"], pins: 2)),
        ("macOS 13, pins hidden", SnipMenuState(captureSupported: false, pins: 1, pinsHidden: true)),
        ("Tools off", SnipMenuState(toolsOn: false)),
        ("Custom keys, one removed", SnipMenuState(custom: true, keys: snipHotKeys([.capture: SnipShortcut(keyCode: UInt32(kVK_ANSI_A), modifiers: [.option, .command]),
                                                                        .pin: SnipShortcut(keyCode: UInt32(kVK_F13))], character: snipPreviewCharacter))),
    ]
    func lines(_ entries: [MenuEntry], depth: Int) -> [String] {
        entries.flatMap { entry -> [String] in
            let keys: [(NSEvent.ModifierFlags, String)] = [(.control, "Ctrl+"), (.option, "Option+"), (.shift, "Shift+"), (.command, "Cmd+")]
            var key = ""
            if let scalar = entry.key.unicodeScalars.first {
                let function = Int(scalar.value) - NSF1FunctionKey
                let name = function >= 0 && function < 19 ? "F\(function + 1)" : entry.key.uppercased()
                key = "    [" + keys.filter { entry.modifiers.contains($0.0) }.map { $0.1 }.joined() + name + "]"
            }
            let mark = entry.checked ? "[x] " : ""
            let off = entry.enabled || !entry.children.isEmpty ? "" : "    (disabled)"
            let line = String(repeating: "    ", count: depth + entry.indent) + mark + entry.title + key + off
            return [line] + lines(entry.children, depth: depth + entry.indent + 1)
        }
    }
    return states.map { name, state in "== \(name)\n" + lines(snipMenuEntries(state), depth: 0).joined(separator: "\n") }.joined(separator: "\n\n") + "\n"
}

func runSnipPreview(_ directory: String) -> Never {
    NSApplication.shared.setActivationPolicy(.prohibited)
    guard !directory.isEmpty, let files = writeSnipPreview(to: directory) else {
        FileHandle.standardError.write(Data("Usage: T-Agent --snip-preview <dir> (the pictures could not be written)\n".utf8))
        exit(1)
    }
    files.forEach { print($0) }
    exit(0)
}
