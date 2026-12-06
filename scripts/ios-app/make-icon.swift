// Draws the iPhone app icon: one 1024 x 1024 PNG (the single-size form of Xcode 14 and later) for
// apps/ios/TAgent/Assets.xcassets/AppIcon.appiconset. A build tool run by hand and committed with its result; not part of the app.
//
//   swiftc -Onone scripts/ios-app/make-icon.swift -o "$TMPDIR/make-icon" && "$TMPDIR/make-icon" apps/ios/TAgent/Assets.xcassets/AppIcon.appiconset/AppIcon.png
//
// App Store icons must be square, full bleed and without transparency (the system rounds the corners): the PNG has no alpha channel.
// The art: a vertical gradient (#1E2230 at the top to #14161C), a bold white "T" drawn from two rounded rectangles (no font needed),
// like scripts/mac-app/make-icon.swift but without its rounded square, margin and shadow.
import CoreGraphics
import Foundation
import ImageIO

func color(_ hex: UInt32) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
}

let arguments = CommandLine.arguments
guard arguments.count == 2 else {
    FileHandle.standardError.write("usage: make-icon <AppIcon.png>\n".data(using: .utf8)!)
    exit(2)
}
let size = 1024
let space = CGColorSpace(name: CGColorSpace.sRGB)!
// noneSkipLast: the pixels carry no alpha channel.
guard let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
    FileHandle.standardError.write("make-icon: cannot make the bitmap\n".data(using: .utf8)!)
    exit(1)
}
cg.setShouldAntialias(true)
cg.interpolationQuality = .high

// The background (y goes up): the lighter colour at the top.
let gradient = CGGradient(colorsSpace: space, colors: [color(0x1E2230), color(0x14161C)] as CFArray, locations: [0, 1])!
cg.drawLinearGradient(gradient, start: CGPoint(x: 512, y: 1024), end: CGPoint(x: 512, y: 0), options: [])

// The "T": a crossbar and a stem, slightly rounded, centred; a little bigger than on the Mac icon because there is no margin around it.
let top: CGFloat = 800, bottom: CGFloat = 224
let bar = CGRect(x: 232, y: top - 144, width: 560, height: 144)
let stem = CGRect(x: 436, y: bottom, width: 152, height: top - bottom)
cg.setFillColor(color(0xFFFFFF))
cg.addPath(CGPath(roundedRect: bar, cornerWidth: 20, cornerHeight: 20, transform: nil))
cg.addPath(CGPath(roundedRect: stem, cornerWidth: 20, cornerHeight: 20, transform: nil))
cg.fillPath()

guard let image = cg.makeImage(),
      let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, "public.png" as CFString, 1, nil) else {
    FileHandle.standardError.write("make-icon: cannot write \(arguments[1])\n".data(using: .utf8)!)
    exit(1)
}
CGImageDestinationAddImage(destination, image, nil)
if !CGImageDestinationFinalize(destination) {
    FileHandle.standardError.write("make-icon: cannot write \(arguments[1])\n".data(using: .utf8)!)
    exit(1)
}
print("icon written to \(arguments[1])")
