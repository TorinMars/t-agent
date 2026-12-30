// Makes the committed app icons from one master picture per icon. A build tool run by hand, committed with its results; not part of the app.
// See "The app icons" in docs/design/page-ui-icons.md.
//
//   swiftc -O scripts/app-icons/make-icons.swift -o "$TMPDIR/make-icons"
//   "$TMPDIR/make-icons" import <art> <master.jpg> [left side]
//       the owner's art (a dark rounded square on a plain backdrop) to a master; "left side": where the square starts and how wide it is,
//       in the art's pixels (by default 200 1648 of 2048, as in the first two pictures; T-Input's was 197 1606 of 2000)
//   "$TMPDIR/make-icons" write <repository folder>       every derived file from the masters t-agent.jpg, t-browser.jpg and t-input.jpg
//
// A master is a full square of 1024 x 1024 without transparency: the art on its own dark background, which fills the corners too. A platform
// that rounds or masks icons itself takes it as it is (padded when its mask is a circle); the others get it clipped to a rounded square here.
// The Mac app's icon is drawn from the master at build time (scripts/mac-app/make-icon.swift), the iPhone's by scripts/ios-app/make-icon.swift.
import CoreGraphics
import Foundation
import ImageIO

let space = CGColorSpace(name: CGColorSpace.sRGB)!

func fail(_ text: String) -> Never {
    FileHandle.standardError.write("make-icons: \(text)\n".data(using: .utf8)!)
    exit(1)
}

// Pixels in rows from the top, RGBA.
struct Bitmap {
    let size: Int
    var data: [UInt8]
    init(size: Int) { self.size = size; data = [UInt8](repeating: 0, count: size * size * 4) }

    func image(alpha: Bool = true) -> CGImage {
        let info = alpha ? CGImageAlphaInfo.premultipliedLast : CGImageAlphaInfo.noneSkipLast
        let provider = CGDataProvider(data: Data(data) as CFData)!
        return CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: size * 4, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: info.rawValue), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)!
    }
}

func load(_ path: String) -> CGImage {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("cannot read \(path)") }
    return image
}

// `draw` works on a square of `size` pixels (y up).
func render(_ size: Int, alpha: Bool = true, _ draw: (CGContext) -> Void) -> Bitmap {
    var bitmap = Bitmap(size: size)
    bitmap.data.withUnsafeMutableBytes { bytes in
        let info = alpha ? CGImageAlphaInfo.premultipliedLast : CGImageAlphaInfo.noneSkipLast
        guard let cg = CGContext(data: bytes.baseAddress, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4, space: space,
                                 bitmapInfo: info.rawValue) else { fail("cannot make a bitmap") }
        cg.interpolationQuality = .high
        cg.setShouldAntialias(true)
        draw(cg)
    }
    return bitmap
}

// Scales in halving steps, so that the thin lines of the art average out instead of breaking up at small sizes.
func scaled(_ image: CGImage, to size: Int) -> CGImage {
    var current = image
    while current.width / 2 > size {
        let half = current.width / 2
        current = render(half) { $0.draw(current, in: CGRect(x: 0, y: 0, width: half, height: half)) }.image()
    }
    return render(size) { $0.draw(current, in: CGRect(x: 0, y: 0, width: size, height: size)) }.image()
}

// The art's background as a gradient: per channel a + b x + c y + d x y (x and y from 0 to 1), fitted to a ring just inside the edge.
struct Background {
    var k = [[Double]]()
    func value(_ channel: Int, _ x: Double, _ y: Double) -> Double {
        let u = min(max(x, 0), 1), v = min(max(y, 0), 1)
        return k[channel][0] + k[channel][1] * u + k[channel][2] * v + k[channel][3] * u * v
    }

    init(of bitmap: Bitmap) {
        let n = bitmap.size
        for channel in 0..<3 {
            // Twice: the second fit leaves out what is not background (the thin frame of the browser's art).
            var fit: [Double]? = nil
            for _ in 0..<2 {
            var m = [[Double]](repeating: [Double](repeating: 0, count: 5), count: 4)
            for y in stride(from: 0, to: n, by: 4) {
                for x in stride(from: 0, to: n, by: 4) {
                    let dx = Double(min(x, n - 1 - x)) / Double(n), dy = Double(min(y, n - 1 - y)) / Double(n)
                    // Near an edge, away from the corners.
                    let ring = (dx > 0.02 && dx < 0.08 && dy > 0.2) || (dy > 0.02 && dy < 0.08 && dx > 0.2)
                    if !ring { continue }
                    let u = Double(x) / Double(n - 1), v = Double(y) / Double(n - 1)
                    let row = [1, u, v, u * v]
                    let value = Double(bitmap.data[(y * n + x) * 4 + channel])
                    if let f = fit, abs(value - (f[0] + f[1] * u + f[2] * v + f[3] * u * v)) > 8 { continue }
                    for i in 0..<4 {
                        for j in 0..<4 { m[i][j] += row[i] * row[j] }
                        m[i][4] += row[i] * value
                    }
                }
            }
            for i in 0..<4 {
                for r in 0..<4 where r != i {
                    let f = m[r][i] / m[i][i]
                    for j in i..<5 { m[r][j] -= f * m[i][j] }
                }
            }
            fit = (0..<4).map { m[$0][4] / m[$0][$0] }
            }
            k.append(fit!)
        }
    }
}

func smooth(_ t: Double) -> Double { let c = min(max(t, 0), 1); return c * c * (3 - 2 * c) }

// How far (x, y) is inside a rounded square from `inset` to `n - inset`; negative outside.
func depth(_ x: Double, _ y: Double, _ n: Double, inset: Double, radius: Double) -> Double {
    let half = n / 2 - inset
    let qx = abs(x - n / 2) - (half - radius), qy = abs(y - n / 2) - (half - radius)
    let outside = (max(qx, 0) * max(qx, 0) + max(qy, 0) * max(qy, 0)).squareRoot()
    return radius - outside - min(max(qx, qy), 0)
}

// The art's rounded square, given as its left (and top) and its side. Its edge (the backdrop's soft shadow, a dark rim) is left out.
func importArt(_ from: String, _ to: String, square area: (Double, Double)?) {
    let art = load(from)
    let factor = Double(art.width) / 2048
    let (left, side) = area ?? (200 * factor, 1648 * factor)
    let crop = CGRect(x: left, y: left, width: side, height: side).integral
    guard let square = art.cropping(to: crop) else { fail("cannot crop \(from)") }
    let n = 1024
    var bitmap = render(n, alpha: false) { $0.draw(square, in: CGRect(x: 0, y: 0, width: n, height: n)) }
    let background = Background(of: bitmap)
    for y in 0..<n {
        for x in 0..<n {
            // Inside the edge the art; towards and past it the fitted gradient. 260 px of 1024 covers both pictures' corner curves.
            let keep = smooth(depth(Double(x), Double(y), Double(n), inset: 8, radius: 260) / 20)
            let at = (y * n + x) * 4
            var wanted = [Double](), far = 0.0
            for c in 0..<3 {
                wanted.append(background.value(c, Double(x) / Double(n - 1), Double(y) / Double(n - 1)))
                far = max(far, abs(Double(bitmap.data[at + c]) - wanted[c]))
            }
            // The art's background has a fine grain that only costs bytes: pixels close to the gradient become the gradient.
            let weight = keep * smooth((far - 4) / 5)
            for c in 0..<3 { bitmap.data[at + c] = UInt8(min(max((wanted[c] + (Double(bitmap.data[at + c]) - wanted[c]) * weight).rounded(), 0), 255)) }
            bitmap.data[at + 3] = 255
        }
    }
    write(bitmap.image(alpha: false), to, type: "public.jpeg", quality: 0.92)
}

// The master drawn over `part` of a canvas of the same background (for masks that are circles): the edges of the two are blended.
func padded(_ master: CGImage, size: Int, part: Double) -> CGImage {
    let n = 1024
    let source = render(n, alpha: false) { $0.draw(master, in: CGRect(x: 0, y: 0, width: n, height: n)) }
    let background = Background(of: source)
    let canvas = Int((Double(n) / part).rounded())
    let margin = Double(canvas - n) / 2
    var out = Bitmap(size: canvas)
    for y in 0..<canvas {
        for x in 0..<canvas {
            let mx = Double(x) - margin, my = Double(y) - margin
            let inX = min(max(Int(mx), 0), n - 1), inY = min(max(Int(my), 0), n - 1)
            let keep = smooth(min(mx, my, Double(n - 1) - mx, Double(n - 1) - my) / 48)
            let at = (y * canvas + x) * 4
            for c in 0..<3 {
                let below = background.value(c, mx / Double(n - 1), my / Double(n - 1))
                out.data[at + c] = UInt8(min(max((below + (Double(source.data[(inY * n + inX) * 4 + c]) - below) * keep).rounded(), 0), 255))
            }
            out.data[at + 3] = 255
        }
    }
    return scaled(out.image(alpha: false), to: size)
}

// Transparent outside a rounded square that fills the picture. `part` below 1 takes only the middle of the master, so small icons show
// the art larger.
func rounded(_ master: CGImage, size: Int, part: Double = 1) -> CGImage {
    let large = 1024
    let inner = render(large) { cg in
        cg.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: large, height: large), cornerWidth: 228, cornerHeight: 228, transform: nil))
        cg.clip()
        let drawn = Double(large) / part, offset = (Double(large) - drawn) / 2
        cg.draw(master, in: CGRect(x: offset, y: offset, width: drawn, height: drawn))
    }.image()
    return scaled(inner, to: size)
}

func opaque(_ image: CGImage) -> CGImage {
    render(image.width, alpha: false) { $0.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height)) }.image(alpha: false)
}

func encoded(_ image: CGImage, type: String = "public.png", quality: Double? = nil) -> Data {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data, type as CFString, 1, nil) else { fail("cannot encode") }
    let options = quality.map { [kCGImageDestinationLossyCompressionQuality: $0] as CFDictionary }
    CGImageDestinationAddImage(destination, image, options)
    if !CGImageDestinationFinalize(destination) { fail("cannot encode") }
    return data as Data
}

func save(_ data: Data, _ path: String) {
    let url = URL(fileURLWithPath: path)
    do {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
    } catch { fail("cannot write \(path): \(error.localizedDescription)") }
}

func write(_ image: CGImage, _ path: String, type: String = "public.png", quality: Double? = nil) {
    save(encoded(image, type: type, quality: quality), path)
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

func writeAll(_ root: String) {
    let agent = load("\(root)/scripts/app-icons/t-agent.jpg")
    let browser = load("\(root)/scripts/app-icons/t-browser.jpg")
    let small = 0.84

    // The web page: favicons, the installed web app ("any" and "maskable") and the iPhone's Home Screen (opaque, the system rounds it).
    let favicon = encoded(rounded(agent, size: 96, part: small)).base64EncodedString()
    save(Data("""
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
      <image width="96" height="96" href="data:image/png;base64,\(favicon)"/>
    </svg>

    """.utf8), "\(root)/public/favicon.svg")
    let favicon32 = encoded(rounded(agent, size: 32, part: small))
    save(favicon32, "\(root)/public/favicon.png")
    save(favicon32, "\(root)/public/favicon32.png")
    save(ico([16, 32, 48].map { ($0, encoded(rounded(agent, size: $0, part: small))) }), "\(root)/public/favicon.ico")
    for size in [192, 512] { write(rounded(agent, size: size), "\(root)/public/icons/icon-\(size).png") }
    write(padded(agent, size: 512, part: 0.84), "\(root)/public/icons/icon-maskable-512.png")
    write(opaque(scaled(agent, to: 180)), "\(root)/public/icons/apple-touch-icon.png")

    for size in [16, 32, 48, 128] { write(rounded(agent, size: size, part: size < 128 ? small : 1), "\(root)/extensions/chrome/icons/\(size).png") }

    // Android: the adaptive icon's background layer is the whole 108 dp canvas (432 px), the art in its middle 68 dp so that any launcher mask
    // keeps it; the logo of the app's own screens is 72 dp at xxxhdpi.
    let res = "\(root)/apps/android/app/src/main/res"
    write(padded(agent, size: 432, part: 68.0 / 108), "\(res)/drawable-nodpi/ic_launcher_art.jpg", type: "public.jpeg", quality: 0.9)
    write(rounded(agent, size: 288), "\(res)/drawable-xxxhdpi/ic_logo.png")
    // Less of the canvas than for T-Agent: the art has a thin frame whose corners a circle mask would cut.
    write(padded(browser, size: 432, part: 63.0 / 108), "\(root)/apps/android/browser/src/main/res/drawable-nodpi/browser_ic_launcher_art.jpg",
          type: "public.jpeg", quality: 0.9)

    // T-Input's keyboard (the Mac input method draws its icon from the master at build time, apps/input-macos/scripts/build.sh).
    let input = load("\(root)/scripts/app-icons/t-input.jpg")
    write(padded(input, size: 432, part: 68.0 / 108), "\(root)/apps/android/keyboard/src/main/res/drawable-nodpi/input_ic_launcher_art.jpg",
          type: "public.jpeg", quality: 0.9)
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.count == 3 && arguments[0] == "import" { importArt(arguments[1], arguments[2], square: nil) }
else if arguments.count == 5 && arguments[0] == "import", let left = Double(arguments[3]), let side = Double(arguments[4]) {
    importArt(arguments[1], arguments[2], square: (left, side))
}
else if arguments.count == 2 && arguments[0] == "write" { writeAll(arguments[1]) }
else { fail("usage: make-icons import <art> <master.jpg> [left side] | write <repository folder>") }
