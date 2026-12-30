// Makes the committed app icons from the owner's SVG masters. A build tool run by hand, committed with its results; not part of the app.
// See "The app icons" in docs/design/page-ui-icons.md.
//
//   swiftc -O scripts/app-icons/make-icons.swift -o "$TMPDIR/make-icons" && "$TMPDIR/make-icons" <repository folder>
//
// The masters are scripts/app-icons/t-agent.svg, t-browser.svg and t-input.svg: 1024 x 1024, a rounded square (rx 224) as the background,
// flat or a corner-to-corner gradient, with the art on it. Pictures are drawn by AppKit; Android gets vector drawables with the same shapes (only the elements these files use:
// anything else stops the tool). The Mac apps and the iPhone app draw their icons from t-agent.png and t-input.png, written here as full
// squares, so that building them does not depend on the SVG support of the macOS that builds.
import AppKit
import ImageIO

let space = CGColorSpace(name: CGColorSpace.sRGB)!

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

// A square of `size` pixels with the SVGs drawn one over the other, each over its middle `part`. `opaque`: no alpha channel.
func render(_ layers: [(svg: String, part: Double)], size: Int, opaque: Bool = false) -> CGImage {
    let info = opaque ? CGImageAlphaInfo.noneSkipLast : CGImageAlphaInfo.premultipliedLast
    guard let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info.rawValue) else {
        fail("cannot make a bitmap")
    }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: false)
    for layer in layers {
        guard let picture = NSImage(data: Data(layer.svg.utf8)) else { fail("AppKit cannot read an SVG") }
        let side = Double(size) * layer.part, at = (Double(size) - side) / 2
        picture.draw(in: NSRect(x: at, y: at, width: side, height: side))
    }
    NSGraphicsContext.current = nil
    return cg.makeImage()!
}

func render(_ svg: String, size: Int, opaque: Bool = false) -> CGImage { render([(svg, 1)], size: size, opaque: opaque) }

// The full-size rectangle of a master.
func isBackground(_ element: XMLElement) -> Bool {
    element.name == "rect" && element.attribute(forName: "width")?.stringValue == "1024" && element.attribute(forName: "height")?.stringValue == "1024"
        && element.attribute(forName: "fill") != nil
}

// A master as two pictures: its background alone and its art alone.
func split(_ svg: String) -> (background: String, art: String) {
    func keep(background: Bool) -> String {
        guard let document = try? XMLDocument(xmlString: svg), let root = document.rootElement() else { fail("cannot read an SVG") }
        var found = 0
        func walk(_ node: XMLElement) {
            for case let element as XMLElement in node.children ?? [] where element.name != "defs" {
                if isBackground(element) { found += 1; if !background { element.detach() } }
                else if element.name == "g" { walk(element) }
                else if background { element.detach() }
            }
        }
        walk(root)
        if found != 1 { fail("a master needs exactly one background rectangle") }
        return document.xmlString
    }
    return (keep(background: true), keep(background: false))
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

struct Gradient {
    var radial: [Double]?   // cx, cy and r as fractions of the box; nil: from corner to corner
    var stops: [(String, Double)]
}

func attributes(of element: XMLElement) -> [String: String] {
    var all = [String: String]()
    for attribute in element.attributes ?? [] { all[attribute.name!] = attribute.stringValue! }
    return all
}

// A shape element as path data.
func pathData(_ element: XMLElement) -> String {
    let all = attributes(of: element)
    func value(_ name: String) -> Double { Double(all[name] ?? "0") ?? 0 }
    switch element.name! {
    case "rect": return roundedRect(value("x"), value("y"), value("width"), value("height"), value("rx"))
    case "circle", "ellipse":
        let rx = element.name == "circle" ? value("r") : value("rx"), ry = element.name == "circle" ? value("r") : value("ry")
        let arc = "a\(number(rx)),\(number(ry)) 0 1 0 "
        return "M\(number(value("cx") - rx)),\(number(value("cy")))\(arc)\(number(2 * rx)),0\(arc)\(number(-2 * rx)),0z"
    case "line": return "M\(number(value("x1"))),\(number(value("y1")))L\(number(value("x2"))),\(number(value("y2")))"
    case "path": return all["d"]!.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    case "polygon": return "M" + all["points"]!.split(separator: " ").joined(separator: " L") + "z"
    default: fail("unknown element <\(element.name!)>")
    }
}

// "translate(x, y)", "rotate(degrees)" or "rotate(degrees x y)", in the order translate then rotate, as the attributes of a <group>.
func group(_ transform: String) -> String {
    var result = ""
    for part in transform.split(separator: ")") {
        let pieces = part.split(separator: "(")
        let name = pieces[0].trimmingCharacters(in: .whitespaces)
        let n = pieces[1].split { !"0123456789.-".contains($0) }.compactMap { Double($0) }
        if name == "translate" && n.count == 2 && result.isEmpty {
            result += " android:translateX=\"\(number(n[0]))\" android:translateY=\"\(number(n[1]))\""
        } else if name == "rotate" && (n.count == 1 || n.count == 3) && !result.contains("rotation") {
            result += " android:rotation=\"\(number(n[0]))\""
            if n.count == 3 {
                if result.contains("translate") { fail("unknown transform \(transform)") }
                result += " android:pivotX=\"\(number(n[1]))\" android:pivotY=\"\(number(n[2]))\""
            }
        } else { fail("unknown transform \(transform)") }
    }
    return result
}

struct Converter {
    var gradients = [String: Gradient]()
    var clips = [String: XMLElement]()
    let inherited = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity"]

    func reference(_ value: String) -> String { String(value.dropFirst(5).dropLast()) }

    // The paint of a fill or a stroke that is a gradient.
    func gradientLines(_ name: String, _ id: String, _ data: String, indent: String) -> [String] {
        guard let gradient = gradients[id] else { fail("unknown gradient \(id)") }
        let area = box(of: data)
        var lines = ["\(indent)    <aapt:attr name=\"android:\(name)\">"]
        if let r = gradient.radial {
            if abs(area.width - area.height) > 2 { fail("a radial gradient on a shape that is not as wide as it is high") }
            lines.append("\(indent)        <gradient android:type=\"radial\" android:centerX=\"\(number(area.minX + r[0] * area.width))\""
                + " android:centerY=\"\(number(area.minY + r[1] * area.height))\" android:gradientRadius=\"\(number(r[2] * area.width))\">")
        } else {
            // SVG's 0,0 to 100%,100% of the box: lines of one colour run parallel to the box's other diagonal.
            let a = 1 / Double(area.width), b = 1 / Double(area.height), k = 2 / (a * a + b * b)
            lines.append("\(indent)        <gradient android:type=\"linear\" android:startX=\"\(number(area.minX))\" android:startY=\"\(number(area.minY))\""
                + " android:endX=\"\(number(area.minX + a * k))\" android:endY=\"\(number(area.minY + b * k))\">")
        }
        for (color, offset) in gradient.stops { lines.append("\(indent)            <item android:offset=\"\(number(offset))\" android:color=\"\(color)\" />") }
        return lines + ["\(indent)        </gradient>", "\(indent)    </aapt:attr>"]
    }

    // The elements of `node` as <path> and <group> lines. `background`: with the full-size rectangle; else it is left out, as its own layer.
    func shapes(_ node: XMLElement, _ style: [String: String], indent: String, background: Bool) -> [String] {
        var lines = [String]()
        for case let element as XMLElement in node.children ?? [] {
            let all = attributes(of: element)
            var mine = style
            for name in inherited { if let value = all[name] { mine[name] = value } }
            if element.name == "defs" { continue }
            if isBackground(element) && !background { continue }
            // A group's opacity goes to each of its shapes: right as long as they do not overlap, as in the masters.
            let turned = all["transform"].map { group($0) }
            var clip: String? = nil
            if let value = all["clip-path"] {
                guard let shape = clips[reference(value)] else { fail("unknown clip path \(value)") }
                // The clip to the whole rounded square changes nothing inside it.
                if attributes(of: shape)["width"] != "1024" { clip = pathData(shape) }
            }
            let inside = indent + (turned != nil || clip != nil ? "    " : "")
            var drawn: [String]
            if element.name == "g" { drawn = shapes(element, mine, indent: inside, background: background) }
            else { drawn = path(element, mine, indent: inside) }
            if turned != nil || clip != nil {
                lines.append("\(indent)<group\(turned ?? "")>")
                if let data = clip { lines.append("\(inside)<clip-path android:pathData=\"\(data)\" />") }
                lines += drawn
                lines.append("\(indent)</group>")
            } else { lines += drawn }
        }
        return lines
    }

    func path(_ element: XMLElement, _ style: [String: String], indent: String) -> [String] {
        let data = pathData(element)
        var parts = ["android:pathData=\"\(data)\""]
        var paints = [String]()
        let filled = style["fill"] ?? "#000000"
        if element.name != "line" && filled != "none" {
            if filled.hasPrefix("url(#") { paints += gradientLines("fillColor", reference(filled), data, indent: indent) }
            else { parts.append("android:fillColor=\"\(filled)\"") }
            if let alpha = style["opacity"] { parts.append("android:fillAlpha=\"\(alpha)\"") }
        }
        if let stroke = style["stroke"], stroke != "none" {
            parts.append("android:strokeWidth=\"\(style["stroke-width"] ?? "1")\"")
            if let cap = style["stroke-linecap"] { parts.append("android:strokeLineCap=\"\(cap)\"") }
            if let join = style["stroke-linejoin"] { parts.append("android:strokeLineJoin=\"\(join)\"") }
            if let alpha = style["opacity"] { parts.append("android:strokeAlpha=\"\(alpha)\"") }
            if stroke.hasPrefix("url(#") { paints += gradientLines("strokeColor", reference(stroke), data, indent: indent) }
            else { parts.append("android:strokeColor=\"\(stroke)\"") }
        }
        let open = "\(indent)<path " + parts.joined(separator: " ")
        return paints.isEmpty ? [open + " />"] : [open + ">"] + paints + ["\(indent)</path>"]
    }

    // What a drawable takes from a master: only its background rectangle (an adaptive icon's background layer, over the whole canvas),
    // only its art (the foreground), or both (the logo, with the rounded corners).
    enum Part { case background, art, all }

    // A vector drawable of `dp` x `dp` whose viewport is the same; the master's 1024 grid covers the middle `side` of it.
    mutating func vector(_ svg: String, comment: String, dp: Double, side: Double, part: Part) -> Data {
        guard let document = try? XMLDocument(xmlString: svg), let root = document.rootElement() else { fail("cannot read an SVG") }
        gradients = [:]
        clips = [:]
        func all(_ name: String) -> [XMLElement] { ((try? root.nodes(forXPath: "//*[local-name()='\(name)']")) ?? []).compactMap { $0 as? XMLElement } }
        func fraction(_ text: String?) -> Double {
            guard let text = text, text.hasSuffix("%"), let value = Double(text.dropLast()) else { fail("a gradient value that is not a percentage") }
            return value / 100
        }
        for element in all("linearGradient") + all("radialGradient") {
            let values = attributes(of: element)
            let stops = element.elements(forName: "stop").map { stop in
                (stop.attribute(forName: "stop-color")!.stringValue!, fraction(stop.attribute(forName: "offset")!.stringValue!))
            }
            if element.name == "radialGradient" {
                gradients[values["id"]!] = Gradient(radial: ["cx", "cy", "r"].map { fraction(values[$0]) }, stops: stops)
            } else {
                if ["x1", "y1", "x2", "y2"].map({ values[$0] ?? "" }) != ["0%", "0%", "100%", "100%"] { fail("only a gradient from corner to corner is known") }
                gradients[values["id"]!] = Gradient(radial: nil, stops: stops)
            }
        }
        for element in all("clipPath") {
            guard let shape = element.children?.compactMap({ $0 as? XMLElement }).first else { fail("an empty clip path") }
            clips[attributes(of: element)["id"]!] = shape
        }
        let at = (dp - side) / 2
        var lines = ["<?xml version=\"1.0\" encoding=\"utf-8\"?>", "<!-- \(comment) Written by scripts/app-icons/make-icons.swift. -->",
                     "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\"" + (gradients.isEmpty ? "" : " xmlns:aapt=\"http://schemas.android.com/aapt\""),
                     "    android:width=\"\(number(dp))dp\" android:height=\"\(number(dp))dp\" android:viewportWidth=\"\(number(dp))\" android:viewportHeight=\"\(number(dp))\">",
                     "    <group android:translateX=\"\(number(at))\" android:translateY=\"\(number(at))\" android:scaleX=\"\(side / 1024)\" android:scaleY=\"\(side / 1024)\">"]
        if part == .background {
            guard let rect = all("rect").first(where: isBackground) else { fail("no background rectangle") }
            // The rectangle reaches past the canvas; its gradient still runs from corner to corner of the 1024 square.
            let reach = (dp / side) * 1024, edge = (reach - 1024) / 2
            let data = "M\(number(-edge)),\(number(-edge))h\(number(reach))v\(number(reach))h\(number(-reach))z"
            let fill = rect.attribute(forName: "fill")!.stringValue!
            if fill.hasPrefix("url(#") {
                lines.append("        <path android:pathData=\"\(data)\">")
                lines += gradientLines("fillColor", reference(fill), roundedRect(0, 0, 1024, 1024, 0), indent: "        ")
                lines.append("        </path>")
            } else { lines.append("        <path android:pathData=\"\(data)\" android:fillColor=\"\(fill)\" />") }
        } else {
            lines += shapes(root, [:], indent: "        ", background: part == .all)
        }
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
    return text
}
// The same picture without rounded corners.
func square(_ svg: String) -> String { svg.replacingOccurrences(of: " rx=\"224\" ry=\"224\"", with: "") }

let agent = master("t-agent"), browser = master("t-browser"), input = master("t-input")

// The full squares the Mac and iPhone icon tools read.
for (name, svg) in [("t-agent", agent), ("t-input", input)] { save(png(render(square(svg), size: 1024, opaque: true)), "\(root)/scripts/app-icons/\(name).png") }

// The web page: favicons, the installed web app ("any" and "maskable") and the iPhone's Home Screen (opaque, the system rounds it).
save(Data(agent.utf8), "\(root)/public/favicon.svg")
let favicon32 = png(render(agent, size: 32))
save(favicon32, "\(root)/public/favicon.png")
save(favicon32, "\(root)/public/favicon32.png")
save(ico([16, 32, 48].map { ($0, png(render(agent, size: $0))) }), "\(root)/public/favicon.ico")
for size in [192, 512] { save(png(render(agent, size: size)), "\(root)/public/icons/icon-\(size).png") }
// The art (the sparkle) reaches 0.49 of the side from the middle; a maskable icon keeps 0.4. The background fills the whole square.
let layers = split(square(agent))
save(png(render([(layers.background, 1), (layers.art, 0.82)], size: 512, opaque: true)), "\(root)/public/icons/icon-maskable-512.png")
save(png(render(square(agent), size: 180, opaque: true)), "\(root)/public/icons/apple-touch-icon.png")
for size in [16, 32, 48, 128] { save(png(render(agent, size: size)), "\(root)/extensions/chrome/icons/\(size).png") }

// Android: adaptive icons of the master's background and its art as vectors. `side`: how many of the 108 dp the 1024 grid covers. 72 is what a
// launcher shows, so the icon looks as drawn; T-Agent's is smaller so that its sparkle stays within 33 dp of the middle (the safe zone of every
// launcher mask).
var converter = Converter()
for (folder, prefix, svg, side, what) in [("app", "", agent, 67.0, "T-Agent"), ("browser", "browser_", browser, 72.0, "The browser"),
                                          ("keyboard", "input_", input, 72.0, "T-Input")] {
    let res = "\(root)/apps/android/\(folder)/src/main/res/drawable"
    save(converter.vector(svg, comment: "\(what)'s icon, the adaptive icon's background.", dp: 108, side: 72, part: .background), "\(res)/\(prefix)ic_launcher_background.xml")
    save(converter.vector(svg, comment: "\(what)'s icon, the adaptive icon's foreground.", dp: 108, side: side, part: .art), "\(res)/\(prefix)ic_launcher_foreground.xml")
}
save(converter.vector(agent, comment: "The app icon as a rounded square, for the Connect, lock and call screens.", dp: 72, side: 72, part: .all),
     "\(root)/apps/android/app/src/main/res/drawable/ic_logo.xml")
