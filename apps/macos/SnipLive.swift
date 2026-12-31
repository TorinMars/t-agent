// T-Agent.app: the real side of the screenshot tools: the screen capture (ScreenCaptureKit, macOS 14 or newer), the window list,
// the permission, the pasteboard, the save panel, the hot keys, and the windows of the overlay and the pins. Nothing here runs in
// --self-test or --snip-preview. See main.swift.
import AppKit
import Carbon
import ScreenCaptureKit

// MARK: - Capture

@available(macOS 14.0, *)
private func captureDisplays(_ done: @escaping ([SnipShot]) -> Void) {
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
        guard let displays = content?.displays, !displays.isEmpty else {
            NSLog("T-Agent: no screen content: %@", error?.localizedDescription ?? "unknown")
            DispatchQueue.main.async { done([]) }
            return
        }
        let group = DispatchGroup()
        let lock = NSLock()
        var pictures: [CGDirectDisplayID: CGImage] = [:]
        for display in displays {
            let filter = SCContentFilter(display: display, excludingWindows: [])
            let configuration = SCStreamConfiguration()
            let scale = CGFloat(filter.pointPixelScale)
            configuration.width = Int(filter.contentRect.width * scale)
            configuration.height = Int(filter.contentRect.height * scale)
            configuration.showsCursor = false
            configuration.captureResolution = .best
            group.enter()
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { image, error in
                lock.lock()
                if let image = image { pictures[display.displayID] = image }
                else { NSLog("T-Agent: a display was not captured: %@", error?.localizedDescription ?? "unknown") }
                lock.unlock()
                group.leave()
            }
        }
        group.notify(queue: .main) {
            done(NSScreen.screens.compactMap { screen in
                guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber,
                      let picture = pictures[CGDirectDisplayID(number.uint32Value)] else { return nil }
                return SnipShot(frame: screen.frame, bounds: CGDisplayBounds(CGDirectDisplayID(number.uint32Value)),
                                image: SnipImage(cg: picture, scale: CGFloat(picture.width) / screen.frame.width))
            })
        }
    }
}

private func windowList() -> [SnipWindowInfo] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return list.compactMap { entry in
        guard let raw = entry[kCGWindowBounds as String] as? NSDictionary, let bounds = CGRect(dictionaryRepresentation: raw) else { return nil }
        return SnipWindowInfo(bounds: bounds, layer: entry[kCGWindowLayer as String] as? Int ?? 0,
                              alpha: entry[kCGWindowAlpha as String] as? Double ?? 1, owner: entry[kCGWindowOwnerName as String] as? String ?? "")
    }
}

private func clipboardImage() -> SnipImage? {
    guard let image = NSImage(pasteboard: .general), image.size.width > 0 else { return nil }
    let pixels = image.representations.map { $0.pixelsWide }.max() ?? 0
    var rect = CGRect(x: 0, y: 0, width: pixels > 0 ? CGFloat(pixels) : image.size.width,
                      height: pixels > 0 ? image.size.height * CGFloat(pixels) / image.size.width : image.size.height)
    guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { return nil }
    return SnipImage(cg: cg, scale: max(1, CGFloat(cg.width) / image.size.width))
}

private func savePanel(_ name: String, _ folder: String, _ done: @escaping (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = name
    panel.directoryURL = URL(fileURLWithPath: folder, isDirectory: true)
    panel.canCreateDirectories = true
    NSApp.activate(ignoringOtherApps: true)
    panel.begin { response in done(response == .OK ? panel.url : nil) }
}

/// What a key types without modifiers in the current keyboard layout (for an input method, the layout under it).
func snipLayoutCharacter(_ keyCode: UInt32) -> String? {
    func layoutData(_ source: TISInputSource?) -> Data? {
        guard let source = source, let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        return Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
    }
    guard let data = layoutData(TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue())
            ?? layoutData(TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue()) else { return nil }
    return data.withUnsafeBytes { bytes -> String? in
        guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
        var deadKeys: UInt32 = 0
        var characters = [UniChar](repeating: 0, count: 4)
        var length = 0
        let status = UCKeyTranslate(layout, UInt16(keyCode), UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                                    OptionBits(kUCKeyTranslateNoDeadKeysMask), &deadKeys, characters.count, &length, &characters)
        return status == noErr && length > 0 ? String(utf16CodeUnits: characters, count: length) : nil
    }
}

func liveSnipServices(hotKeys: SnipHotKeyCenter, reopen: @escaping () -> Void) -> SnipServices {
    var supported = false
    if #available(macOS 14.0, *) { supported = true }
    return SnipServices(
        captureSupported: supported,
        hasPermission: { CGPreflightScreenCaptureAccess() },
        requestPermission: { CGRequestScreenCaptureAccess() },
        capture: { done in
            if #available(macOS 14.0, *) { captureDisplays(done) } else { done([]) }
        },
        windows: windowList,
        readClipboardImage: clipboardImage,
        copyImage: { image in
            let board = NSPasteboard.general
            board.clearContents()
            if let png = snipPNG(image) { board.setData(png, forType: .png) }
            if let tiff = NSImage(cgImage: image.cg, size: image.pointSize).tiffRepresentation { board.setData(tiff, forType: .tiff) }
        },
        copyText: { text in
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        },
        chooseSaveURL: savePanel,
        write: { data, url in (try? data.write(to: url, options: .atomic)) != nil },
        register: { hotKeys.register($0) },
        unregisterAll: { hotKeys.unregisterAll() },
        closeMenus: { hotKeys.closeMenus($0) },
        runningBundleIds: { NSWorkspace.shared.runningApplications.compactMap { $0.bundleIdentifier } },
        keyCharacter: snipLayoutCharacter,
        openSystemSettings: {
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                NSWorkspace.shared.open(url)
            }
        },
        reopen: reopen, now: Date.init, home: NSHomeDirectory())
}

// MARK: - Windows

/// Borderless and non-activating: it takes keys without bringing the app forward.
private final class SnipPanel: NSPanel {
    override var canBecomeKey: Bool { true }

    convenience init(frame: NSRect, level: NSWindow.Level) {
        self.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        self.level = level
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        animationBehavior = .none
    }
}

final class LiveSnipPresenter: NSObject, SnipPresenter, NSWindowDelegate {
    weak var controller: SnipController?
    private var overlays: [(NSPanel, SnipOverlayView)] = []
    private var pins: [(NSPanel, SnipPinView)] = []
    private(set) var pinsHidden = false
    private var shortcuts: (window: NSWindow, view: SnipShortcutView, monitor: Any?, done: (SnipShortcuts?) -> Void)?

    var overlayShown: Bool { !overlays.isEmpty }
    var pinCount: Int { pins.count }

    func showOverlay(_ shots: [SnipShot], windows: [SnipWindowInfo]) {
        closeOverlay()
        let mouse = NSEvent.mouseLocation
        for shot in shots {
            let view = SnipOverlayView(shot: shot, windows: snipPickableWindows(windows, display: shot.bounds))
            view.pinKey = controller?.pinKey
            view.copyText = { [weak self] text in self?.controller?.services.copyText(text) }
            view.onBegin = { [weak self, weak view] in
                self?.overlays.forEach { if $0.1 !== view { $0.1.reset() } }
            }
            view.onFinish = { [weak self] finish, image, frame in
                self?.closeOverlay()
                self?.controller?.finish(finish, image: image, frame: frame)
            }
            let panel = SnipPanel(frame: shot.frame, level: .screenSaver)
            panel.contentView = view
            panel.setFrame(shot.frame, display: true)
            panel.acceptsMouseMovedEvents = true
            panel.orderFrontRegardless()
            overlays.append((panel, view))
            if shot.frame.contains(mouse) {
                panel.makeKey()
                panel.makeFirstResponder(view)
                view.point(at: CGPoint(x: mouse.x - shot.frame.minX, y: shot.frame.maxY - mouse.y))
            }
        }
    }

    func pinSelection() -> Bool {
        guard let view = overlays.first(where: { $0.1.selection != nil })?.1 else { return false }
        view.perform(.pin)
        return true
    }

    func closeOverlay() {
        let closing = overlays
        overlays = []
        closing.forEach { $0.0.orderOut(nil) }
        NSCursor.arrow.set()
    }

    func pin(_ image: SnipImage, at frame: CGRect?) {
        var zoom: CGFloat = 1
        var place = frame
        if place == nil {
            let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
            let centered = snipCenteredPin(size: image.pointSize, screen: screen?.visibleFrame ?? CGRect(x: 0, y: 0, width: 800, height: 600))
            zoom = centered.zoom
            place = centered.frame
        }
        let view = SnipPinView(image: image, zoom: zoom)
        view.actions = SnipPinActions(
            copy: { [weak self] in self?.controller?.services.copyImage($0) },
            save: { [weak self] in self?.controller?.save($0) },
            copyText: { [weak self] in self?.controller?.services.copyText($0) },
            close: { [weak self] in self?.close($0) },
            closeAll: { [weak self] in self?.closeAllPins() })
        let panel = SnipPanel(frame: CGRect(origin: place!.origin, size: view.shownSize), level: .floating)
        panel.hasShadow = true
        panel.delegate = self
        panel.contentView = view
        pins.append((panel, view))
        if pinsHidden { setPinsHidden(false) }
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(view)
    }

    private func close(_ view: SnipPinView) {
        guard let index = pins.firstIndex(where: { $0.1 === view }) else { return }
        pins.remove(at: index).0.orderOut(nil)
    }

    func setPinsHidden(_ hidden: Bool) {
        pinsHidden = hidden
        pins.forEach { hidden ? $0.0.orderOut(nil) : $0.0.orderFrontRegardless() }
    }

    func closeAllPins() {
        pins.forEach { $0.0.orderOut(nil) }
        pins = []
        pinsHidden = false
    }

    func showShortcuts(_ keys: SnipShortcuts, character: @escaping (UInt32) -> String?, done: @escaping (SnipShortcuts?) -> Void) {
        if let open = shortcuts {
            NSApp.activate(ignoringOtherApps: true)
            open.window.makeKeyAndOrderFront(nil)
            return
        }
        let view = SnipShortcutView(keys: keys, character: character)
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: SnipShortcutView.size), styleMask: [.titled, .closable],
                              backing: .buffered, defer: false)
        window.title = "Screenshot Shortcuts"
        window.appearance = NSAppearance(named: .darkAqua)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.delegate = self
        window.center()
        view.onDone = { [weak self] in self?.finishShortcuts($0) }
        // Before the menu and the buttons see the key, so that Cmd+W, Return or Esc can be recorded.
        let monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak view] event in
            guard let view = view, event.window === view.window, view.press(keyCode: event.keyCode, flags: event.modifierFlags) else { return event }
            return nil
        }
        shortcuts = (window, view, monitor, done)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    func closeShortcuts() { finishShortcuts(nil) }

    private func finishShortcuts(_ keys: SnipShortcuts?) {
        guard let open = shortcuts else { return }
        shortcuts = nil
        if let monitor = open.monitor { NSEvent.removeMonitor(monitor) }
        open.window.orderOut(nil)
        open.done(keys)
    }

    func windowWillClose(_ notification: Notification) {
        if (notification.object as? NSWindow) === shortcuts?.window { finishShortcuts(nil) }
    }

    func windowDidBecomeKey(_ notification: Notification) {
        ((notification.object as? NSWindow)?.contentView as? SnipPinView)?.focused = true
    }

    func windowDidResignKey(_ notification: Notification) {
        ((notification.object as? NSWindow)?.contentView as? SnipPinView)?.focused = false
        ((notification.object as? NSWindow)?.contentView as? SnipShortcutView)?.stopRecording()
    }

    func askPermission() -> SnipPermissionChoice {
        let alert = NSAlert()
        alert.messageText = "T-Agent needs Screen Recording"
        alert.informativeText = "Turn on T-Agent in System Settings \u{2192} Privacy & Security \u{2192} Screen & System Audio Recording. "
            + "macOS applies the permission to a newly started app, so reopen T-Agent afterwards."
        alert.addButton(withTitle: "Open System Settings")
        alert.addButton(withTitle: "Reopen T-Agent")
        alert.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .openSettings
        case .alertSecondButtonReturn: return .reopen
        default: return .cancel
        }
    }

    func showProblem(_ title: String, _ text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }
}

// MARK: - Wiring

/// The screenshot tools of a running app: the controller, its windows, its hot keys and the watch on apps that start or quit.
final class SnipTools {
    let controller: SnipController
    private let presenter = LiveSnipPresenter()
    private let hotKeys = SnipHotKeyCenter()
    private var observers: [NSObjectProtocol] = []

    init(preferences: AppPreferences, reopen: @escaping () -> Void) {
        controller = SnipController(services: liveSnipServices(hotKeys: hotKeys, reopen: reopen), preferences: preferences)
        controller.presenter = presenter
        presenter.controller = controller
        hotKeys.onPress = { [weak controller] in controller?.hotKey($0) }
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { [weak controller] _ in
                controller?.appsChanged()
            })
        }
        controller.start()
    }
}
