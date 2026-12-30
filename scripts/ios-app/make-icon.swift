// Draws the iPhone app icon: one 1024 x 1024 PNG (the single-size form of Xcode 14 and later) for
// apps/ios/TAgent/Assets.xcassets/AppIcon.appiconset. A build tool run by hand and committed with its result; not part of the app.
//
//   swiftc -Onone scripts/ios-app/make-icon.swift -o "$TMPDIR/make-icon" &&
//     "$TMPDIR/make-icon" scripts/app-icons/t-agent.png apps/ios/TAgent/Assets.xcassets/AppIcon.appiconset/AppIcon.png
//
// App Store icons must be square, full bleed and without transparency (the system rounds the corners): the PNG has no alpha channel.
// The art is the master (a full square, scripts/app-icons/make-icons.swift).
import CoreGraphics
import Foundation
import ImageIO

let arguments = CommandLine.arguments
guard arguments.count == 3, let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, nil),
      let art = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    FileHandle.standardError.write("usage: make-icon <master picture> <AppIcon.png>\n".data(using: .utf8)!)
    exit(2)
}
let size = 1024
let space = CGColorSpace(name: CGColorSpace.sRGB)!
// noneSkipLast: the pixels carry no alpha channel.
guard let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
    FileHandle.standardError.write("make-icon: cannot make the bitmap\n".data(using: .utf8)!)
    exit(1)
}
cg.interpolationQuality = .high
cg.draw(art, in: CGRect(x: 0, y: 0, width: size, height: size))

guard let image = cg.makeImage(),
      let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: arguments[2]) as CFURL, "public.png" as CFString, 1, nil) else {
    FileHandle.standardError.write("make-icon: cannot write \(arguments[2])\n".data(using: .utf8)!)
    exit(1)
}
CGImageDestinationAddImage(destination, image, nil)
if !CGImageDestinationFinalize(destination) {
    FileHandle.standardError.write("make-icon: cannot write \(arguments[2])\n".data(using: .utf8)!)
    exit(1)
}
print("icon written to \(arguments[2])")
