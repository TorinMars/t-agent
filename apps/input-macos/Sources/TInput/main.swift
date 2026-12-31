import AppKit
import Carbon.HIToolbox
import InputMethodKit

// The T-Input input method. macOS starts it from ~/Library/Input Methods/.
//
// Two options serve the build and never start the input method:
//   --write-icon <file.tiff>          the input source's icon
//   --self-check <new user folder>    the bundle's engine and data, typing a fixed test string
//   --render-candidates <file.png>    the candidate window with fixed sample words
//   --render-voice <file.png>         the voice capsule with fixed sample words
//   --render-mode-label <file.png>    the two labels under the text cursor
// And one serves T-Agent's automatic update: --selected-input-source prints "selected" or "not-selected".

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments == ["--selected-input-source"] {
    var selected = false
    if let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
       let raw = TISGetInputSourceProperty(source, kTISPropertyBundleID) {
        selected = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String == Bundle.main.bundleIdentifier
    }
    print(selected ? "selected" : "not-selected")
    exit(0)
}
if arguments.count == 2 {
    switch arguments[0] {
    case "--write-icon": BuildTools.writeIcon(to: URL(fileURLWithPath: arguments[1]))
    case "--self-check": BuildTools.selfCheck(userData: URL(fileURLWithPath: arguments[1]))
    case "--render-candidates": BuildTools.renderCandidates(to: URL(fileURLWithPath: arguments[1]))
    case "--render-voice": BuildTools.renderVoice(to: URL(fileURLWithPath: arguments[1]))
    case "--render-mode-label": BuildTools.renderModeLabel(to: URL(fileURLWithPath: arguments[1]))
    default: break
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationWillTerminate(_ notification: Notification) {
        AppContext.shared.shutdown()
    }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.accessory)

guard let connection = Bundle.main.object(forInfoDictionaryKey: "InputMethodConnectionName") as? String,
      let server = IMKServer(name: connection, bundleIdentifier: Bundle.main.bundleIdentifier) else {
    exit(1)
}
AppContext.shared.start()
application.run()
withExtendedLifetime(server) {}
