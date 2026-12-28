// T-Agent.app: the screenshot tools' coordinator: what the menu and the hot keys do, the Screen Recording permission path, the last
// capture, copy and save, and the menu entries. Every outside effect is injected (SnipServices: capture, window list, pasteboard,
// save, hot keys, running apps, permission; SnipPresenter: the windows and alerts), so --self-test runs it with fakes and puts no
// window on screen. The real ones are in SnipLive.swift. See main.swift and docs/design/mac-screenshot.md.
import AppKit

// MARK: - Injected

/// The picture of one display: `frame` in AppKit screen coordinates (window placement), `bounds` in global display coordinates
/// (origin at the top left of the main display, the window list's).
struct SnipShot {
    var frame: CGRect
    var bounds: CGRect
    var image: SnipImage
}

struct SnipServices {
    /// macOS 14 or newer (ScreenCaptureKit's screenshots).
    var captureSupported: Bool
    var hasPermission: () -> Bool
    /// CGRequestScreenCaptureAccess: shows the system's question once; true when already granted.
    var requestPermission: () -> Bool
    /// Every display, frozen; an empty list when it failed.
    var capture: (@escaping ([SnipShot]) -> Void) -> Void
    var windows: () -> [SnipWindowInfo]
    var readClipboardImage: () -> SnipImage?
    var copyImage: (SnipImage) -> Void
    var copyText: (String) -> Void
    /// A save panel: the suggested name and folder; nil when cancelled.
    var chooseSaveURL: (String, String, @escaping (URL?) -> Void) -> Void
    var write: (Data, URL) -> Bool
    var register: (SnipHotKey) -> Bool
    var unregisterAll: () -> Void
    var runningBundleIds: () -> [String]
    var openSystemSettings: () -> Void
    var reopen: () -> Void
    var now: () -> Date
    var home: String
}

enum SnipPermissionChoice: Equatable { case openSettings, reopen, cancel }

enum SnipFinish { case cancel, copy, save, pin }

/// The windows: the capture overlay, the pins and the alerts.
protocol SnipPresenter: AnyObject {
    var overlayShown: Bool { get }
    var pinCount: Int { get }
    var pinsHidden: Bool { get }
    func showOverlay(_ shots: [SnipShot], windows: [SnipWindowInfo])
    /// Pins the overlay's selection where it is (the pin hot key while the overlay is open); false without a selection.
    func pinSelection() -> Bool
    func closeOverlay()
    /// `frame` in screen coordinates; nil puts it in the middle of the screen with the pointer.
    func pin(_ image: SnipImage, at frame: CGRect?)
    func setPinsHidden(_ hidden: Bool)
    func closeAllPins()
    func askPermission() -> SnipPermissionChoice
    func showProblem(_ title: String, _ text: String)
}

// MARK: - Decisions

enum SnipPermissionStep: Equatable { case capture, requestThenAlert, alert }

/// Granted: capture. Else the system is asked once per run, then the alert explains.
func snipPermissionStep(granted: Bool, asked: Bool) -> SnipPermissionStep {
    if granted { return .capture }
    return asked ? .alert : .requestThenAlert
}

func snipFileName(_ date: Date, timeZone: TimeZone = .current) -> String {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_US_POSIX")
    format.timeZone = timeZone
    format.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
    return "Screenshot \(format.string(from: date)).png"
}

/// The folder a save panel opens in: the last used, else ~/Desktop.
func snipSaveFolder(_ last: String?, home: String) -> String {
    if let folder = last, folder.hasPrefix("/") { return folder }
    return (home as NSString).appendingPathComponent("Desktop")
}

// MARK: - Menu

enum SnipCommand: Equatable {
    case capture, pinClipboard, togglePins, closePins, toggleTools
    case preset(SnipPreset)
}

struct SnipMenuState: Equatable {
    var toolsOn = true
    var captureSupported = true
    var preset = SnipPreset.function
    var snipaste = false
    /// The labels of the keys another app holds.
    var failed: [String] = []
    var pins = 0
    var pinsHidden = false
}

/// The Screenshot group of the menu bar menu.
func snipMenuEntries(_ state: SnipMenuState) -> [MenuEntry] {
    let heading = MenuEntry(title: "Screenshot", enabled: false)
    let toggle = MenuEntry(title: "Screenshot Tools", command: .snip(.toggleTools), checked: state.toolsOn, indent: 1)
    if !state.toolsOn { return [heading, toggle] }
    let registered = snipHotKeysToRegister(preset: state.preset, toolsOn: true, snipaste: state.snipaste)
        .filter { !state.failed.contains($0.label) }
    func entry(_ title: String, _ command: SnipCommand, _ action: SnipHotKeyAction? = nil, enabled: Bool = true) -> MenuEntry {
        var made = MenuEntry(title: title, command: .snip(command), enabled: enabled, indent: 1)
        if let key = registered.first(where: { $0.action == action }) {
            made.key = key.menuKey
            made.modifiers = key.modifiers
        }
        return made
    }
    func note(_ title: String) -> MenuEntry { MenuEntry(title: title, enabled: false, indent: 1) }
    var entries = [heading]
    entries.append(entry("Capture", .capture, .capture, enabled: state.captureSupported))
    if !state.captureSupported { entries.append(note("Capture needs macOS 14")) }
    entries.append(entry("Pin from Clipboard", .pinClipboard, .pin))
    entries.append(entry(state.pinsHidden ? "Show Pins" : "Hide Pins", .togglePins, .togglePins, enabled: state.pins > 0))
    entries.append(entry("Close All Pins", .closePins, enabled: state.pins > 0))
    var shortcuts = MenuEntry(title: "Shortcuts", indent: 1)
    shortcuts.children = SnipPreset.allCases.map { preset in
        MenuEntry(title: preset.title, command: .snip(.preset(preset)), checked: preset == state.preset)
    }
    entries.append(shortcuts)
    if state.preset == .function && state.snipaste { entries.append(note("Snipaste is running and uses F1 / F3")) }
    if !state.failed.isEmpty { entries.append(note("Not registered (used by another app): \(state.failed.joined(separator: ", "))")) }
    entries.append(toggle)
    return entries
}

// MARK: - Controller

final class SnipController {
    let services: SnipServices
    let preferences: AppPreferences
    weak var presenter: SnipPresenter?
    private(set) var lastCapture: SnipImage?
    private(set) var failedKeys: [String] = []
    private(set) var snipaste = false
    private var capturing = false
    private var askedPermission = false

    init(services: SnipServices, preferences: AppPreferences) {
        self.services = services
        self.preferences = preferences
    }

    var toolsOn: Bool { preferences.screenshotTools }
    var preset: SnipPreset { SnipPreset(rawValue: preferences.screenshotPreset ?? "") ?? .function }

    func start() { applyHotKeys() }

    private func applyHotKeys() {
        services.unregisterAll()
        snipaste = snipasteRunning(services.runningBundleIds())
        failedKeys = snipHotKeysToRegister(preset: preset, toolsOn: toolsOn, snipaste: snipaste)
            .filter { !services.register($0) }.map { $0.label }
    }

    /// An app started or quit: only a change of Snipaste matters.
    func appsChanged() {
        if snipasteRunning(services.runningBundleIds()) != snipaste { applyHotKeys() }
    }

    func hotKey(_ action: SnipHotKeyAction) {
        guard toolsOn else { return }
        switch action {
        case .capture: capture()
        case .pin: pinClipboard()
        case .togglePins: togglePins()
        }
    }

    func perform(_ command: SnipCommand) {
        switch command {
        case .capture: capture()
        case .pinClipboard: pinClipboard()
        case .togglePins: togglePins()
        case .closePins: presenter?.closeAllPins()
        case .toggleTools:
            preferences.screenshotTools.toggle()
            if !toolsOn { presenter?.closeOverlay() }
            applyHotKeys()
        case .preset(let preset):
            preferences.screenshotPreset = preset.rawValue
            applyHotKeys()
        }
    }

    func capture() {
        guard toolsOn, services.captureSupported, !capturing, presenter?.overlayShown == false else { return }
        switch snipPermissionStep(granted: services.hasPermission(), asked: askedPermission) {
        case .capture: break
        case .requestThenAlert:
            askedPermission = true
            if !services.requestPermission() {
                explainPermission()
                return
            }
        case .alert:
            explainPermission()
            return
        }
        capturing = true
        // Read before the overlay windows exist.
        let windows = services.windows()
        services.capture { [weak self] shots in
            guard let self = self else { return }
            self.capturing = false
            if shots.isEmpty {
                self.presenter?.showProblem("Could not take the screenshot", "macOS returned no picture of the screen.")
            } else {
                self.presenter?.showOverlay(shots, windows: windows)
            }
        }
    }

    private func explainPermission() {
        switch presenter?.askPermission() ?? .cancel {
        case .openSettings: services.openSystemSettings()
        case .reopen: services.reopen()
        case .cancel: break
        }
    }

    /// The picture on the clipboard, else the last capture. While the overlay is open: its selection.
    func pinClipboard() {
        guard toolsOn, let presenter = presenter else { return }
        if presenter.overlayShown {
            _ = presenter.pinSelection()
            return
        }
        guard let image = services.readClipboardImage() ?? lastCapture else { return }
        presenter.pin(image, at: nil)
    }

    func togglePins() {
        guard let presenter = presenter, presenter.pinCount > 0 else { return }
        presenter.setPinsHidden(!presenter.pinsHidden)
    }

    /// The overlay ended with a picture (nil for cancel); it is closed by now.
    func finish(_ finish: SnipFinish, image: SnipImage?, frame: CGRect?) {
        guard finish != .cancel, let picture = image else { return }
        lastCapture = picture
        switch finish {
        case .copy: services.copyImage(picture)
        case .save: save(picture)
        case .pin: presenter?.pin(picture, at: frame)
        case .cancel: break
        }
    }

    func save(_ image: SnipImage) {
        let folder = snipSaveFolder(preferences.screenshotFolder, home: services.home)
        services.chooseSaveURL(snipFileName(services.now()), folder) { [weak self] url in
            guard let self = self, let url = url else { return }
            if let data = snipPNG(image), self.services.write(data, url) {
                self.preferences.screenshotFolder = url.deletingLastPathComponent().path
            } else {
                self.presenter?.showProblem("Could not save the screenshot", url.path)
            }
        }
    }

    var menuState: SnipMenuState {
        SnipMenuState(toolsOn: toolsOn, captureSupported: services.captureSupported, preset: preset, snipaste: snipaste, failed: failedKeys,
                      pins: presenter?.pinCount ?? 0, pinsHidden: presenter?.pinsHidden ?? false)
    }
}
