// T-Agent.app: a native macOS window for the T-Agent web service. The Node server stays what it is (PM2 or launchd runs
// it, browsers and phones use it); the app shows its page in a WKWebView, keeps a menu bar item with the service's state,
// web addresses and Start / Restart / Stop, and opens t-agent:// links. AppKit and WebKit only, no dependencies, built with
// the Command Line Tools (scripts/build-mac-app.js makes the bundle). The source is every *.swift file of this folder,
// compiled together; this file (main.swift) is the entry point, because Swift runs top-level code only from main.swift:
//
//   Config          app.json, the data home, the server address, the web addresses, the app version
//   URLPolicy       same origin, navigation decisions, the microphone rule, page URLs, download names
//   DeepLink        t-agent://show and t-agent://open?path=...
//   ServiceControl  the pm2 / launchd commands, the process runner and the health check
//   ServiceMonitor  the running / not running state machine, the automatic start, the check timers
//   Placeholder     the not-running view
//   StatusMenu      the menu bar item
//   StatusMark      the menu bar icons' drawing, also in T-Input
//   InputLink       T-Input's menu in the app's menu bar item (distributed notifications, injected)
//   MainMenu        the main menu (the Edit menu makes Cmd+C / V / X / A / Z work in the page)
//   MainWindow      the window, the web view and its delegates
//   WindowChrome    the merged title bar: the window buttons over the page, the page script, dragging
//   InputSource     English input while the person spells a word on the Learn page (Carbon TIS, injected)
//   Reopen          starting the installed app again when the page asks (the bundle on disk was replaced)
//   AppDelegate     the wiring, the links, the preferences, the real services
//   SnipGeometry    screenshot tools: selection, placement, window picking, pin limits (pure)
//   SnipHotKeys     screenshot tools: shortcut presets, the Snipaste rule, the overlay's keys, Carbon hot keys
//   SnipShortcuts   screenshot tools: recorded shortcuts: which keys, their names, the saved text (pure)
//   SnipShortcutView screenshot tools: the shortcuts window's content
//   SnipDrawing     screenshot tools: the drawings, undo and redo, the finished picture
//   SnipText        screenshot tools: recognising and selecting text (Vision, VisionKit)
//   SnipController  screenshot tools: the menu and hot key actions, permission, save, menu entries (effects injected)
//   SnipOverlayView screenshot tools: the capture overlay and its toolbar
//   SnipPin         screenshot tools: a pinned picture
//   SnipLive        screenshot tools: capture, pasteboard, save panel, the real windows
//   SnipPreview     --snip-preview
//   SnipSelfTest    the screenshot tools' checks of --self-test
//   SelfTest        --self-test
//
//   swiftc -O -swift-version 5 -target x86_64-apple-macos12.0 -framework AppKit -framework WebKit -framework Vision -Xlinker -weak_framework -Xlinker ScreenCaptureKit -Xlinker -weak_framework -Xlinker VisionKit $(ls apps/macos/*.swift | sort) -o T-Agent
//
// --self-test  run the logic checks with fake files, health checks, processes, timers and openers: no window, no network,
//              no process, never the real ~/.tagent or the app's defaults; print ok / FAIL lines and "N passed, M failed",
//              exit 0 only when every check passed
// --snip-preview <dir>  draw the screenshot tools' screens from a made-up picture into PNG files in <dir>: no window, no
//              permission, no picture of the real screen
// --version    print the version of the app (CFBundleShortVersionString; "dev" outside a bundle) and exit
import AppKit

// MARK: - Entry point

if CommandLine.arguments.contains("--self-test") {
    runSelfTest()
}
if let flag = CommandLine.arguments.firstIndex(of: "--snip-preview") {
    let next = flag + 1
    runSnipPreview(next < CommandLine.arguments.count ? CommandLine.arguments[next] : "")
}
if CommandLine.arguments.contains("--version") {
    print(appVersion())
    exit(0)
}

let preferences = UserDefaultsPreferences()
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate(services: liveServices(preferences: preferences), preferences: preferences)
app.delegate = delegate
app.run()
