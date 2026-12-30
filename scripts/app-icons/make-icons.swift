// Makes the committed app icons from the owner's SVG masters. A build tool run by hand, committed with its results; not part of the app.
// See "The app icons" in docs/design/page-ui-icons.md.
//
//   swiftc -O scripts/app-icons/make-icons.swift -o "$TMPDIR/make-icons" && "$TMPDIR/make-icons" <repository folder>
//
// The masters are scripts/app-icons/t-agent.svg, t-browser.svg and t-input.svg: 1024 x 1024, a rounded square (rx 224) of one flat colour
// with the art on it. Pictures are drawn by AppKit; Android gets vector drawables with the same shapes (only the elements these files use:
// anything else stops the tool). The Mac apps and the iPhone app draw their icons from t-agent.png and t-input.png, written here as full
// squares, so that building them does not depend on the SVG support of the macOS that builds.
import AppKit
import ImageIO

let space = CGColorSpace(name: CGColorSpace.sRGB)!
let backgroundColor = "#0F172A"

func fail(_ text: String) -> Never {
    FileHandle.standardError.write("make-icons: \(text)\n".data(using: .utf8)!)
    exit(1)
}

func save(_ data: Data, _ path: String) {
    let url = URL(fileURLWithPath: path)
    do {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
    } catch { fail("cannot write \(path): \(error.localizedDescription)") }
}

// A square of `size` pixels; the SVG is drawn over its middle `part`. `fill` colours the rest (and makes the picture opaque).
func render(_ svg: String, size: Int, part: Double = 1, fill: Bool = false) -> CGImage {
    guard let picture = NSImage(data: Data(svg.utf8)) else { fail("AppKit cannot read an SVG") }
    let info = fill ? CGImageAlphaInfo.noneSkipLast : CGImageAlphaInfo.premultipliedLast
    guard let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info.rawValue) else {
        fail("cannot make a bitmap")
    }
    if fill {
        cg.setFillColor(CGColor(srgbRed: 15 / 255, green: 23 / 255, blue: 42 / 255, alpha: 1))
        cg.fill(CGRect(x: 0, y: 0, width: size, height: size))
    }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: false)
    let side = Double(size) * part, at = (Double(size) - side) / 2
    picture.draw(in: NSRect(x: at, y: at, width: side, height: side))
    NSGraphicsContext.current = nil
    return cg.makeImage()!
}

func png(_ image: CGImage) -> Data {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { fail("cannot encode") }
    CGImageDestinationAddImage(destination, image, nil)
    if !CGImageDestinationFinalize(destination) { fail("cannot encode") }
    return data as Data
}

// An .ico file whose pictures are PNG data.
func ico(_ pictures: [(Int, Data)]) -> Data {
    var out = Data()
    func put(_ value: Int, _ bytes: Int) { for i in 0..<bytes { out.append(UInt8((value >> (8 * i)) & 0xff)) } }
    put(0, 2); put(1, 2); put(pictures.count, 2)
    var offset = 6 + 16 * pictures.count
    for (size, data) in pictures {
        put(size, 1); put(size, 1); put(0, 1); put(0, 1); put(1, 2); put(32, 2); put(data.count, 4); put(offset, 4)
        offset += data.count
    }
    for (_, data) in pictures { out.append(data) }
    return out
}

// MARK: Android vector drawables

// The box of a path's shape (x, y, width, height) in the 1024 grid, for a gradient given in fractions of it.
func box(of path: String) -> CGRect {
    let n = 1024
    let image = render("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 1024\" width=\"1024\" height=\"1024\"><path d=\"\(path)\"/></svg>", size: n)
    var pixels = [UInt8](repeating: 0, count: n * n * 4)
    pixels.withUnsafeMutableBytes { bytes in
        let cg = CGContext(data: bytes.baseAddress, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4, space: space,
                           bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        cg.draw(image, in: CGRect(x: 0, y: 0, width: n, height: n))
    }
    var left = n, right = -1, top = n, bottom = -1
    for y in 0..<n {
        for x in 0..<n where pixels[(y * n + x) * 4 + 3] > 127 {
            left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
        }
    }
    return CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)
}

func number(_ value: Double) -> String {
    let rounded = (value * 1000).rounded() / 1000
    return rounded == rounded.rounded() ? String(Int(rounded)) : String(rounded)
}

func roundedRect(_ x: Double, _ y: Double, _ w: Double, _ h: Double, _ r: Double) -> String {
    if r == 0 { return "M\(number(x)),\(number(y))h\(number(w))v\(number(h))h\(number(-w))z" }
    let a = "a\(number(r)),\(number(r)) 0 0 1 "
    return "M\(number(x + r)),\(number(y))h\(number(w - 2 * r))\(a)\(number(r)),\(number(r))v\(number(h - 2 * r))\(a)\(number(-r)),\(number(r))"
        + "h\(number(2 * r - w))\(a)\(number(-r)),\(number(-r))v\(number(2 * r - h))\(a)\(number(r)),\(number(-r))z"
}

struct Converter {
    var gradients = [String: [(String, Double)]]()
    let inherited = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"]

    // The elements of `node` as <path> and <group> lines. The full-size background rectangle is left out: it is its own layer.
    func shapes(_ node: XMLElement, _ style: [String: String], indent: String) -> [String] {
        var lines = [String]()
        for case let element as XMLElement in node.children ?? [] {
            var attributes = [String: String]()
            for attribute in element.attributes ?? [] { attributes[attribute.name!] = attribute.stringValue! }
            var mine = style
            for name in inherited { if let value = attributes[name] { mine[name] = value } }
            func value(_ name: String) -> Double { Double(attributes[name] ?? "0") ?? 0 }
            let data: String
            switch element.name! {
            case "defs": continue
            case "g":
                if let transform = attributes["transform"] {
                    let numbers = transform.split { !"0123456789.-".contains($0) }.compactMap { Double($0) }
                    if numbers.count != 3 || !transform.hasPrefix("translate(") || !transform.contains("rotate(") { fail("unknown transform \(transform)") }
                    lines.append("\(indent)<group android:translateX=\"\(number(numbers[0]))\" android:translateY=\"\(number(numbers[1]))\" android:rotation=\"\(number(numbers[2]))\">")
                    lines += shapes(element, mine, indent: indent + "    ")
                    lines.append("\(indent)</group>")
                } else { lines += shapes(element, mine, indent: indent) }
                continue
            case "rect":
                if value("width") == 1024 && value("height") == 1024 { continue }
                data = roundedRect(value("x"), value("y"), value("width"), value("height"), value("rx"))
            case "circle", "ellipse":
                let rx = element.name == "circle" ? value("r") : value("rx"), ry = element.name == "circle" ? value("r") : value("ry")
                let arc = "a\(number(rx)),\(number(ry)) 0 1 0 "
                data = "M\(number(value("cx") - rx)),\(number(value("cy")))\(arc)\(number(2 * rx)),0\(arc)\(number(-2 * rx)),0z"
            case "line": data = "M\(number(value("x1"))),\(number(value("y1")))L\(number(value("x2"))),\(number(value("y2")))"
            case "path": data = attributes["d"]!.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            case "polygon": data = "M" + attributes["points"]!.split(separator: " ").joined(separator: " L") + "z"
            default: fail("unknown element <\(element.name!)>")
            }

            var path = ["android:pathData=\"\(data)\""]
            var gradient = [String]()
            let filled = mine["fill"] ?? "#000000"
            if element.name != "line" && filled != "none" { path.append("android:fillColor=\"\(filled)\"") }
            if let stroke = mine["stroke"], stroke != "none" {
                path.append("android:strokeWidth=\"\(mine["stroke-width"] ?? "1")\"")
                if let cap = mine["stroke-linecap"] { path.append("android:strokeLineCap=\"\(cap)\"") }
                if let join = mine["stroke-linejoin"] { path.append("android:strokeLineJoin=\"\(join)\"") }
                if stroke.hasPrefix("url(#") {
                    let id = String(stroke.dropFirst(5).dropLast())
                    guard let stops = gradients[id] else { fail("unknown gradient \(id)") }
                    // SVG's 0,0 to 100%,100% of the box: lines of one colour run parallel to the box's other diagonal.
                    let area = box(of: data)
                    let a = 1 / Double(area.width), b = 1 / Double(area.height), k = 2 / (a * a + b * b)
                    gradient.append("\(indent)    <aapt:attr name=\"android:strokeColor\">")
                    gradient.append("\(indent)        <gradient android:type=\"linear\" android:startX=\"\(number(area.minX))\" android:startY=\"\(number(area.minY))\""
                        + " android:endX=\"\(number(area.minX + a * k))\" android:endY=\"\(number(area.minY + b * k))\">")
                    for (color, offset) in stops { gradient.append("\(indent)            <item android:offset=\"\(number(offset))\" android:color=\"\(color)\" />") }
                    gradient.append("\(indent)        </gradient>")
                    gradient.append("\(indent)    </aapt:attr>")
                } else { path.append("android:strokeColor=\"\(stroke)\"") }
            }
            let open = "\(indent)<path " + path.joined(separator: " ")
            lines += gradient.isEmpty ? [open + " />"] : [open + ">"] + gradient + ["\(indent)</path>"]
        }
        return lines
    }

    // A vector drawable of `dp` x `dp` whose viewport is the same; the art's 1024 grid covers the middle `side` of it. `rounded` adds the
    // background's rounded square (the logo); without it the drawable is transparent around the art (an adaptive icon's foreground).
    mutating func vector(_ svg: String, comment: String, dp: Double, side: Double, rounded: Bool) -> Data {
        guard let document = try? XMLDocument(xmlString: svg), let root = document.rootElement() else { fail("cannot read an SVG") }
        gradients = [:]
        for case let gradient as XMLElement in (try? root.nodes(forXPath: "//*[local-name()='linearGradient']")) ?? [] {
            let ends = ["x1", "y1", "x2", "y2"].map { gradient.attribute(forName: $0)?.stringValue ?? "" }
            if ends != ["0%", "0%", "100%", "100%"] { fail("only a gradient from corner to corner is known") }
            gradients[gradient.attribute(forName: "id")!.stringValue!] = gradient.elements(forName: "stop").map { stop in
                (stop.attribute(forName: "stop-color")!.stringValue!, Double(stop.attribute(forName: "offset")!.stringValue!.dropLast())! / 100)
            }
        }
        let at = (dp - side) / 2
        var lines = ["<?xml version=\"1.0\" encoding=\"utf-8\"?>", "<!-- \(comment) Written by scripts/app-icons/make-icons.swift. -->",
                     "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\"" + (gradients.isEmpty ? "" : " xmlns:aapt=\"http://schemas.android.com/aapt\""),
                     "    android:width=\"\(number(dp))dp\" android:height=\"\(number(dp))dp\" android:viewportWidth=\"\(number(dp))\" android:viewportHeight=\"\(number(dp))\">",
                     "    <group android:translateX=\"\(number(at))\" android:translateY=\"\(number(at))\" android:scaleX=\"\(side / 1024)\" android:scaleY=\"\(side / 1024)\">"]
        if rounded { lines.append("        <path android:pathData=\"\(roundedRect(0, 0, 1024, 1024, 224))\" android:fillColor=\"\(backgroundColor)\" />") }
        lines += shapes(root, [:], indent: "        ")
        lines += ["    </group>", "</vector>", ""]
        return Data(lines.joined(separator: "\n").utf8)
    }
}

// MARK: Everything

let arguments = CommandLine.arguments
guard arguments.count == 2 else { fail("usage: make-icons <repository folder>") }
let root = arguments[1]

func master(_ name: String) -> String {
    guard let text = try? String(contentsOfFile: "\(root)/scripts/app-icons/\(name).svg", encoding: .utf8) else { fail("cannot read \(name).svg") }
    if !text.contains("fill=\"\(backgroundColor)\"") { fail("\(name).svg has another background colour") }
    return text
}
// The same picture without rounded corners.
func square(_ svg: String) -> String { svg.replacingOccurrences(of: " rx=\"224\" ry=\"224\"", with: "") }

let agent = master("t-agent"), browser = master("t-browser"), input = master("t-input")

// The full squares the Mac and iPhone icon tools read.
for (name, svg) in [("t-agent", agent), ("t-input", input)] { save(png(render(square(svg), size: 1024, fill: true)), "\(root)/scripts/app-icons/\(name).png") }

// The web page: favicons, the installed web app ("any" and "maskable") and the iPhone's Home Screen (opaque, the system rounds it).
save(Data(agent.utf8), "\(root)/public/favicon.svg")
let favicon32 = png(render(agent, size: 32))
save(favicon32, "\(root)/public/favicon.png")
save(favicon32, "\(root)/public/favicon32.png")
save(ico([16, 32, 48].map { ($0, png(render(agent, size: $0))) }), "\(root)/public/favicon.ico")
for size in [192, 512] { save(png(render(agent, size: size)), "\(root)/public/icons/icon-\(size).png") }
// The art reaches 0.47 of the side from the middle; a maskable icon keeps 0.4.
save(png(render(square(agent), size: 512, part: 0.84, fill: true)), "\(root)/public/icons/icon-maskable-512.png")
save(png(render(square(agent), size: 180, fill: true)), "\(root)/public/icons/apple-touch-icon.png")
for size in [16, 32, 48, 128] { save(png(render(agent, size: size)), "\(root)/extensions/chrome/icons/\(size).png") }

// Android: adaptive icons of a flat background and a vector foreground. `side`: how many of the 108 dp the art's 1024 grid covers, so that
// its farthest point stays within 33 dp of the middle (the safe zone of every launcher mask).
var converter = Converter()
let shape = """
<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android">
    <solid android:color="\(backgroundColor)" />
</shape>

"""
for (folder, prefix, svg, side, what) in [("app", "", agent, 68.0, "T-Agent"), ("browser", "browser_", browser, 72.0, "The browser"),
                                          ("keyboard", "input_", input, 65.0, "T-Input")] {
    let res = "\(root)/apps/android/\(folder)/src/main/res/drawable"
    save(Data(shape.utf8), "\(res)/\(prefix)ic_launcher_background.xml")
    save(converter.vector(svg, comment: "\(what)'s icon, the adaptive icon's foreground.", dp: 108, side: side, rounded: false), "\(res)/\(prefix)ic_launcher_foreground.xml")
}
save(converter.vector(agent, comment: "The app icon as a rounded square, for the Connect, lock and call screens.", dp: 72, side: 72, rounded: true),
     "\(root)/apps/android/app/src/main/res/drawable/ic_logo.xml")
