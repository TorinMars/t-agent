// Draws the T-Agent.app icon into an .iconset folder (the ten PNG files `iconutil -c icns` turns into AppIcon.icns). A build tool run by
// scripts/build-mac-app.js, not part of the app. See "Building and installing" in docs/design/mac-app.md.
//
//   make-icon <folder.iconset> <master picture>
//
// The art is the given picture (a full square; scripts/app-icons/t-agent.png here, t-input.png for T-Input.app), on a 1024 grid: clipped to a rounded square (824 x 824 at 100, the
// standard macOS margin, corner radius 185) with a soft drop shadow.
import AppKit
import ImageIO

let sizes: [(name: String, pixels: Int)] = [
    ("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64), ("icon_128x128", 128),
    ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512), ("icon_512x512", 512), ("icon_512x512@2x", 1024),
]

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

// Draws in the 1024 grid (y up). `scale` is pixels per grid unit: shadows are not scaled by the transform, so they take it by hand.
func draw(_ cg: CGContext, art: CGImage, scale: CGFloat) {
    let shape = CGRect(x: 100, y: 100, width: 824, height: 824)
    let outline = CGPath(roundedRect: shape, cornerWidth: 185, cornerHeight: 185, transform: nil)

    // The clipped art casts the drop shadow itself (a little below the shape, as in the system icons): no shape of another colour lies under
    // it, which would show as a rim around a light picture.
    cg.saveGState()
    cg.setShadow(offset: CGSize(width: 0, height: -10 * scale), blur: 28 * scale, color: color(0x000000, 0.35))
    cg.beginTransparencyLayer(auxiliaryInfo: nil)
    cg.addPath(outline)
    cg.clip()
    cg.draw(art, in: shape)
    cg.endTransparencyLayer()
    cg.restoreGState()
}

func render(pixels: Int, art: CGImage, to url: URL) -> Bool {
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    guard let cg = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                             bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
    let scale = CGFloat(pixels) / 1024
    cg.scaleBy(x: scale, y: scale)
    cg.interpolationQuality = .high
    cg.setShouldAntialias(true)
    draw(cg, art: art, scale: scale)
    guard let image = cg.makeImage(),
          let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(destination, image, nil)
    return CGImageDestinationFinalize(destination)
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
    FileHandle.standardError.write("usage: make-icon <folder.iconset> <master picture>\n".data(using: .utf8)!)
    exit(2)
}
let folder = URL(fileURLWithPath: arguments[1], isDirectory: true)
guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[2]) as CFURL, nil),
      let art = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    FileHandle.standardError.write("make-icon: cannot read \(arguments[2])\n".data(using: .utf8)!)
    exit(1)
}
do {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
} catch {
    FileHandle.standardError.write("make-icon: cannot create \(folder.path): \(error.localizedDescription)\n".data(using: .utf8)!)
    exit(1)
}
for size in sizes {
    let file = folder.appendingPathComponent("\(size.name).png")
    if !render(pixels: size.pixels, art: art, to: file) {
        FileHandle.standardError.write("make-icon: cannot write \(file.path)\n".data(using: .utf8)!)
        exit(1)
    }
}
print("\(sizes.count) icon files written to \(folder.path)")
