// swift-tools-version:5.9
import PackageDescription

// The pinned librime of shared/pins.json, fetched by shared/fetch.py.
let rimeLib = Context.packageDirectory + "/../vendor/librime-macos/1.19.0/dist/lib"
let linkRime: [LinkerSetting] = [.unsafeFlags(["-L", rimeLib]), .linkedLibrary("rime.1")]

let package = Package(
    name: "TInput",
    platforms: [.macOS(.v12)],
    targets: [
        .target(name: "CRime"),
        // Key handling with no engine and no window: what the tests cover.
        .target(name: "TInputKit"),
        .target(name: "TInputRime", dependencies: ["CRime", "TInputKit"]),
        .executableTarget(
            name: "rime-check",
            dependencies: ["TInputRime", "TInputKit"],
            linkerSettings: linkRime + [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", rimeLib])]
        ),
        .executableTarget(
            name: "TInput",
            dependencies: ["TInputRime", "TInputKit"],
            linkerSettings: linkRime + [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
        .testTarget(name: "TInputKitTests", dependencies: ["TInputKit"]),
    ]
)
