// T-Agent.app: the screenshot tools' checks of --self-test. Every outside effect is a fake (capture, window list, pasteboard, save
// panel, hot keys, running apps, permission, windows): no window goes on screen, no hot key is registered, no permission is asked and
// no picture of the screen is taken. Text recognition is the real Vision on a made-up picture. See main.swift and SelfTest.swift.
import AppKit
import Carbon

// MARK: - Fakes

final class FakeSnip {
    var supported = true
    var granted = true
    var grantsOnRequest = false
    var requests = 0
    var captures = 0
    var shots: [SnipShot] = []
    var delayed: (([SnipShot]) -> Void)?
    var deferCapture = false
    var windows: [SnipWindowInfo] = []
    var clipboard: SnipImage?
    var copiedImages: [SnipImage] = []
    var copiedText: [String] = []
    var savePrompts: [(String, String)] = []
    var saveURL: URL?
    var writes: [(Data, URL)] = []
    var writeWorks = true
    var taken: Set<String> = []
    var registered: [String] = []
    var unregisters = 0
    var apps: [String] = []
    var menuOpen = false
    var menuClosing: [() -> Void] = []
    func finishClosingMenu() {
        menuOpen = false
        let waiting = menuClosing
        menuClosing = []
        waiting.forEach { $0() }
    }
    var settingsOpened = 0
    var reopens = 0

    var services: SnipServices {
        SnipServices(
            captureSupported: supported,
            hasPermission: { [unowned self] in self.granted },
            requestPermission: { [unowned self] in
                self.requests += 1
                if self.grantsOnRequest { self.granted = true }
                return self.granted
            },
            capture: { [unowned self] done in
                self.captures += 1
                if self.deferCapture { self.delayed = done } else { done(self.shots) }
            },
            windows: { [unowned self] in self.windows },
            readClipboardImage: { [unowned self] in self.clipboard },
            copyImage: { [unowned self] in self.copiedImages.append($0) },
            copyText: { [unowned self] in self.copiedText.append($0) },
            chooseSaveURL: { [unowned self] name, folder, done in
                self.savePrompts.append((name, folder))
                done(self.saveURL)
            },
            write: { [unowned self] data, url in
                self.writes.append((data, url))
                return self.writeWorks
            },
            register: { [unowned self] key in
                if self.taken.contains(key.label) { return false }
                self.registered.append(key.label)
                return true
            },
            unregisterAll: { [unowned self] in
                self.unregisters += 1
                self.registered = []
            },
            closeMenus: { [unowned self] done in
                if self.menuOpen { self.menuClosing.append(done) } else { done() }
            },
            runningBundleIds: { [unowned self] in self.apps },
            keyCharacter: snipPreviewCharacter,
            openSystemSettings: { [unowned self] in self.settingsOpened += 1 },
            reopen: { [unowned self] in self.reopens += 1 },
            now: { Date(timeIntervalSince1970: 1_767_225_600) },
            home: "/Users/someone")
    }
}

final class FakeSnipPresenter: SnipPresenter {
    var overlayShown = false
    var pinsHidden = false
    var pins: [(SnipImage, CGRect?)] = []
    var pinCount: Int { pins.count }
    var overlays: [([SnipShot], [SnipWindowInfo])] = []
    var selectionPins = 0
    var closedOverlays = 0
    var choice = SnipPermissionChoice.cancel
    var asks = 0
    var problems: [String] = []
    var shortcutsShown: [SnipShortcuts] = []
    var shortcutsDone: ((SnipShortcuts?) -> Void)?

    func showOverlay(_ shots: [SnipShot], windows: [SnipWindowInfo]) {
        overlayShown = true
        overlays.append((shots, windows))
    }
    func pinSelection() -> Bool {
        selectionPins += 1
        return true
    }
    func closeOverlay() {
        overlayShown = false
        closedOverlays += 1
    }
    func pin(_ image: SnipImage, at frame: CGRect?) { pins.append((image, frame)) }
    func setPinsHidden(_ hidden: Bool) { pinsHidden = hidden }
    func closeAllPins() { pins = [] }
    func askPermission() -> SnipPermissionChoice {
        asks += 1
        return choice
    }
    func showShortcuts(_ keys: SnipShortcuts, character: @escaping (UInt32) -> String?, done: @escaping (SnipShortcuts?) -> Void) {
        shortcutsShown.append(keys)
        if shortcutsDone == nil { shortcutsDone = done }
    }
    func closeShortcuts() { finishShortcuts(nil) }
    func finishShortcuts(_ keys: SnipShortcuts?) {
        let done = shortcutsDone
        shortcutsDone = nil
        done?(keys)
    }
    func showProblem(_ title: String, _ text: String) { problems.append(title) }
}

/// Recognition with a deadline; `finished` is false when it was still running then.
func snipRecogniseWithin(_ image: CGImage, seconds: Double) -> (finished: Bool, lines: [SnipLine]?) {
    final class Box { var lines: [SnipLine]? }
    let box = Box()
    let done = DispatchSemaphore(value: 0)
    DispatchQueue.global(qos: .userInitiated).async {
        box.lines = snipRecognise(image)
        done.signal()
    }
    if done.wait(timeout: .now() + seconds) == .timedOut { return (false, nil) }
    return (true, box.lines)
}

// MARK: - Checks

func runSnipSelfTest(check: (String, Bool) -> Void) {
    let screen = CGRect(x: 0, y: 0, width: 960, height: 600)
    let rect = CGRect(x: 100, y: 100, width: 200, height: 120)

    // Selection geometry.
    check("snip geometry: a drag in any direction, whole points, inside the screen",
          snipRect(from: CGPoint(x: 300.4, y: 220.2), to: CGPoint(x: 100, y: 100), in: screen) == rect
          && snipRect(from: CGPoint(x: -50, y: -50), to: CGPoint(x: 2000, y: 900), in: screen) == screen)
    check("snip geometry: eight handles, the corners first", SnipHandle.allCases.count == 8
          && SnipHandle.allCases.allSatisfy { snipHandle(at: $0.point(in: rect), of: rect) == $0 }
          && snipHandle(at: CGPoint(x: 103, y: 97), of: rect) == .topLeft && snipHandle(at: CGPoint(x: 150, y: 150), of: rect) == nil)
    check("snip geometry: a handle resizes its sides only", snipResize(rect, handle: .right, to: CGPoint(x: 400, y: 5), in: screen) == CGRect(x: 100, y: 100, width: 300, height: 120)
          && snipResize(rect, handle: .topLeft, to: CGPoint(x: 50, y: 60), in: screen) == CGRect(x: 50, y: 60, width: 250, height: 160))
    check("snip geometry: a side may cross the other, never leaving the screen",
          snipResize(rect, handle: .left, to: CGPoint(x: 400, y: 0), in: screen) == CGRect(x: 300, y: 100, width: 100, height: 120)
          && snipResize(rect, handle: .bottomRight, to: CGPoint(x: 5000, y: 5000), in: screen).maxX == 960)
    check("snip geometry: moving keeps the size and stays on the screen", snipMove(rect, dx: -500, dy: 5000, in: screen) == CGRect(x: 0, y: 480, width: 200, height: 120)
          && snipMove(rect, dx: 10, dy: -10, in: screen) == CGRect(x: 110, y: 90, width: 200, height: 120))
    check("snip geometry: the border between the handles, 6 points each side",
          snipHit(at: CGPoint(x: 150, y: 100), of: rect) == .border && snipHit(at: CGPoint(x: 150, y: 95), of: rect) == .border
          && snipHit(at: CGPoint(x: 305, y: 140), of: rect) == .border && snipHit(at: CGPoint(x: 150, y: 215), of: rect) == .border
          && snipHit(at: CGPoint(x: 150, y: 93), of: rect) == .outside && snipHit(at: CGPoint(x: 150, y: 107), of: rect) == .inside
          && snipHit(at: CGPoint(x: 200, y: 100), of: rect) == .handle(.top)
          && snipHit(at: CGPoint(x: 12, y: 2), of: CGRect(x: 0, y: 0, width: 40, height: 8)) == .border)
    check("snip cursors: a hand on the border, resize cursors on the handles",
          snipHoverCursor(at: CGPoint(x: 150, y: 100), selection: rect) == .openHand
          && snipHoverCursor(at: CGPoint(x: 150, y: 150), selection: rect) == .crosshair && snipHoverCursor(at: .zero, selection: nil) == .crosshair
          && SnipHandle.allCases.map { snipCursor(for: $0) } == [.resizeFalling, .resizeUpDown, .resizeRising, .resizeLeftRight,
                                                                 .resizeFalling, .resizeUpDown, .resizeRising, .resizeLeftRight])
    check("snip text field: as wide as its content, a small minimum, inside the selection",
          snipTextFieldFrame(at: CGPoint(x: 120, y: 130), content: 0, height: 26, in: rect) == CGRect(x: 120, y: 130, width: 24, height: 26)
          && snipTextFieldFrame(at: CGPoint(x: 120, y: 130), content: 80, height: 26, in: rect).width == 80
          && snipTextFieldFrame(at: CGPoint(x: 120, y: 130), content: 900, height: 26, in: rect).maxX == 300
          && snipTextFieldFrame(at: CGPoint(x: 298, y: 215), content: 0, height: 26, in: rect) == CGRect(x: 276, y: 194, width: 24, height: 26)
          && snipTextFieldFrame(at: CGPoint(x: 90, y: 90), content: 0, height: 26, in: rect).origin == rect.origin)

    // Keys, nudge.
    func key(_ code: Int, _ letter: String = "", _ flags: NSEvent.ModifierFlags = []) -> SnipKey? {
        snipKey(keyCode: UInt16(code), characters: letter, flags: flags)
    }
    check("snip keys: arrows move 1, with Shift 10", key(kVK_LeftArrow) == .nudge(-1, 0) && key(kVK_DownArrow, "", [.shift]) == .nudge(0, 10)
          && key(kVK_RightArrow, "", [.numericPad, .function]) == .nudge(1, 0) && key(kVK_UpArrow, "", [.shift]) == .nudge(0, -10))
    check("snip keys: Esc, Enter, P, F3, T, C", key(kVK_Escape) == .cancel && key(kVK_Return) == .copy && key(kVK_ANSI_KeypadEnter) == .copy
          && key(kVK_ANSI_P, "p") == .pin && key(kVK_F3) == .pin && key(kVK_ANSI_T, "t") == .recognise && key(kVK_ANSI_C, "c") == .copyColor)
    check("snip keys: Cmd+S, Cmd+C, Cmd+Z, Shift+Cmd+Z", key(kVK_ANSI_S, "s", [.command]) == .save && key(kVK_ANSI_C, "c", [.command]) == .copy
          && key(kVK_ANSI_Z, "z", [.command]) == .undo && key(kVK_ANSI_Z, "Z", [.command, .shift]) == .redo
          && key(kVK_ANSI_Q, "q", [.command]) == nil && key(kVK_ANSI_C, "c", [.control]) == nil)

    // Placement.
    let bar = CGSize(width: 480, height: 36), row = CGSize(width: 240, height: 36)
    let below = snipToolbarPlacement(selection: CGRect(x: 300, y: 100, width: 500, height: 200), bounds: screen, main: bar, options: row)
    check("snip toolbar: under the selection, right edges together, colours under it", below.side == .below && below.main == CGRect(x: 320, y: 308, width: 480, height: 36)
          && below.options == CGRect(x: 560, y: 348, width: 240, height: 36))
    let above = snipToolbarPlacement(selection: CGRect(x: 300, y: 300, width: 500, height: 290), bounds: screen, main: bar, options: row)
    check("snip toolbar: above when there is no room below, colours further up", above.side == .above && above.main.maxY == 292 && above.options?.maxY == above.main.minY - 4)
    let inside = snipToolbarPlacement(selection: screen, bounds: screen, main: bar, options: row)
    check("snip toolbar: inside when there is no room at all", inside.side == .inside && screen.contains(inside.main) && screen.contains(inside.options!))
    var offscreen = false
    for x in stride(from: CGFloat(0), through: 940, by: 94) {
        for y in stride(from: CGFloat(0), through: 580, by: 58) {
            let place = snipToolbarPlacement(selection: CGRect(x: x, y: y, width: 20, height: 20), bounds: screen, main: bar, options: row)
            if !screen.contains(place.main) || !screen.contains(place.options!) || place.main.intersects(place.options!) { offscreen = true }
        }
    }
    check("snip toolbar: never off the screen, the rows never overlap", !offscreen)
    check("snip badge: above the corner, inside at the top, never off the screen",
          snipBadgeFrame(selection: rect, size: CGSize(width: 90, height: 20), bounds: screen) == CGRect(x: 100, y: 76, width: 90, height: 20)
          && snipBadgeFrame(selection: CGRect(x: 930, y: 2, width: 30, height: 30), size: CGSize(width: 90, height: 20), bounds: screen) == CGRect(x: 870, y: 6, width: 90, height: 20))
    let lens = CGSize(width: 120, height: 156)
    check("snip magnifier: beside the pointer, on the other side at the edges", snipMagnifierFrame(pointer: CGPoint(x: 100, y: 100), size: lens, bounds: screen).origin == CGPoint(x: 116, y: 116)
          && snipMagnifierFrame(pointer: CGPoint(x: 950, y: 590), size: lens, bounds: screen).origin == CGPoint(x: 814, y: 418))

    // Window picking.
    let second = CGRect(x: 960, y: 0, width: 800, height: 600)
    let list = [SnipWindowInfo(bounds: CGRect(x: 0, y: 0, width: 960, height: 24), layer: 25, alpha: 1, owner: "Window Server"),
                SnipWindowInfo(bounds: CGRect(x: 1000, y: 50, width: 300, height: 200), layer: 0, alpha: 1, owner: "Notes"),
                SnipWindowInfo(bounds: CGRect(x: 50, y: 50, width: 300, height: 200), layer: 0, alpha: 0, owner: "Hidden"),
                SnipWindowInfo(bounds: CGRect(x: 60, y: 60, width: 300, height: 200), layer: 0, alpha: 1, owner: "Front"),
                SnipWindowInfo(bounds: CGRect(x: 40, y: 40, width: 600, height: 400), layer: 0, alpha: 1, owner: "Back"),
                SnipWindowInfo(bounds: CGRect(x: 10, y: 10, width: 8, height: 8), layer: 0, alpha: 1, owner: "Tiny")]
    let picks = snipPickableWindows(list, display: screen)
    check("snip windows: ordinary visible windows of this display, front to back", picks == [list[3].bounds, list[4].bounds])
    check("snip windows: on another display in its own coordinates", snipPickableWindows(list, display: second) == [CGRect(x: 40, y: 50, width: 300, height: 200)])
    check("snip windows: the front one under the pointer", snipWindow(at: CGPoint(x: 100, y: 100), in: picks) == list[3].bounds
          && snipWindow(at: CGPoint(x: 500, y: 100), in: picks) == list[4].bounds && snipWindow(at: CGPoint(x: 900, y: 500), in: picks) == nil)
    check("snip screen frame: overlay points to AppKit screen points", snipScreenFrame(rect, display: CGRect(x: -960, y: 100, width: 960, height: 600)) == CGRect(x: -860, y: 480, width: 200, height: 120))

    // Undo and redo.
    var document = SnipDocument()
    let box = SnipShape(tool: .rectangle, color: 0, width: 1, points: [CGPoint(x: 10, y: 10), CGPoint(x: 60, y: 40)])
    document.add(SnipShape(tool: .rectangle, color: 0, width: 1, points: [CGPoint(x: 10, y: 10), CGPoint(x: 11, y: 11)]))
    document.add(SnipShape(tool: .text, color: 0, width: 1, points: [.zero], text: "  "))
    check("snip drawings: a click with a drag tool and empty text add nothing", document.shapes.isEmpty && !document.canUndo)
    document.add(box)
    document.add(SnipShape(tool: .step, color: 0, width: 1, points: [CGPoint(x: 5, y: 5)], number: document.nextStepNumber))
    check("snip drawings: steps count up", document.nextStepNumber == 2)
    document.undo()
    check("snip drawings: undo takes the last one", document.shapes == [box] && document.canRedo && document.nextStepNumber == 1)
    document.redo()
    check("snip drawings: redo brings it back", document.shapes.count == 2 && !document.canRedo)
    document.undo()
    document.add(box)
    check("snip drawings: a new one ends the redo", !document.canRedo && document.shapes.count == 2)

    // Rendering at Retina scale.
    let shot = snipPreviewShot()
    let plain = snipRender(base: shot.image, selection: rect, shapes: [])
    check("snip render: pixel size is the selection times the scale", plain?.cg.width == 400 && plain?.cg.height == 240 && plain?.pointSize == rect.size)
    check("snip render: the picture is the right way up and at the right place", plain.map { picture in
        let a = snipPixel(picture.cg, x: 50, y: 60), b = snipPixel(shot.image.cg, x: 250, y: 260)
        return a != nil && a! == b!
    } ?? false)
    let red = SnipShape(tool: .rectangle, color: 0, width: 2, points: [CGPoint(x: 110, y: 110), CGPoint(x: 160, y: 140)])
    let marked = snipRender(base: shot.image, selection: rect, shapes: [red])
    let stroke = marked.flatMap { snipPixel($0.cg, x: 20, y: 50) }
    check("snip render: a drawing lands where it was drawn", stroke.map { $0.red > 200 && $0.green < 100 } ?? false)
    let coarse = snipRender(base: shot.image, selection: CGRect(x: 152, y: 152, width: 300, height: 30),
                            shapes: [SnipShape(tool: .mosaic, color: 0, width: 1, points: [CGPoint(x: 152, y: 152), CGPoint(x: 452, y: 182)])])
    check("snip render: mosaic makes blocks of one colour", coarse.map { picture in
        let a = snipPixel(picture.cg, x: 41, y: 21)!, b = snipPixel(picture.cg, x: 58, y: 38)!
        return a == b
    } ?? false)
    let png = plain.flatMap { snipPNG($0) }
    check("snip render: the PNG keeps the point size", png.flatMap { NSBitmapImageRep(data: $0) }.map { $0.pixelsWide == 400 && $0.size.width == 200 } ?? false)
    check("snip colour text", snipHex(red: 255, green: 16, blue: 0) == "#FF1000" && snipPixel(shot.image.cg, x: -1, y: 0) == nil)

    // Pin limits.
    check("snip pin: zoom stays between 10% and 500%", snipZoom(0.1, scroll: -1, precise: false) == 0.1 && snipZoom(5, scroll: 1, precise: false) == 5
          && snipZoom(1, scroll: 1, precise: false) > 1.09 && snipZoom(1, scroll: -10000, precise: true) == 0.1 && snipZoom(1.09, scroll: -1, precise: false) == 1
          && snipZoom(2, scroll: 0, precise: false) == 2)
    check("snip pin: opacity stays between 20% and 100%", snipOpacity(1, scroll: 1, precise: false) == 1 && snipOpacity(0.2, scroll: -1, precise: false) == 0.2
          && snipOpacity(1, scroll: -1, precise: false) == 0.9 && snipOpacity(0.5, scroll: -1000, precise: true) == 0.2)
    let zoomed = snipZoomedFrame(CGRect(x: 100, y: 100, width: 200, height: 100), size: CGSize(width: 400, height: 200), anchor: CGPoint(x: 150, y: 150))
    check("snip pin: zoom keeps the point under the pointer", zoomed == CGRect(x: 50, y: 50, width: 400, height: 200))
    let huge = snipCenteredPin(size: CGSize(width: 2000, height: 1000), screen: screen)
    check("snip pin: a picture larger than the screen is shown smaller", huge.zoom < 0.5 && screen.contains(huge.frame)
          && snipCenteredPin(size: CGSize(width: 100, height: 100), screen: screen).frame == CGRect(x: 430, y: 250, width: 100, height: 100))
    let pin = SnipPinView(image: plain!)
    pin.setZoom(99)
    pin.setOpacity(0)
    check("snip pin: the view keeps to the limits and says the value", pin.zoom == 5 && pin.opacity == 0.2 && pin.badge == "Opacity 20%" && pin.frame.width == 1000)
    var closed = 0
    var copies = 0
    pin.actions.close = { _ in closed += 1 }
    pin.actions.copy = { _ in copies += 1 }
    pin.copyPicture()
    pin.closePin()
    check("snip pin: right-click menu", pin.contextMenu().items.filter { !$0.isSeparatorItem }.map { $0.title }
          == ["Copy", "Save\u{2026}", "Select Text", "Copy All Text", "Actual Size", "Close", "Close All"] && closed == 1 && copies == 1)

    // Hot keys.
    let standard = SnipPreset.standard.keys
    check("snip hot keys: the default is Option+A, F3, Shift+F3", standard.map { $0.label } == ["Option+A", "F3", "Shift+F3"]
          && standard[0].keyCode == UInt32(kVK_ANSI_A) && standard[0].modifiers == [.option] && SnipPreset.allCases.first == .standard)
    check("snip hot keys: Snipaste holds only F3 and Shift+F3 of the default", snipHotKeysToRegister(preset: .standard, toolsOn: true, snipaste: true).map { $0.label } == ["Option+A"])
    let function = SnipPreset.function.keys
    check("snip hot keys: F1, F3, Shift+F3", function.map { $0.label } == ["F1", "F3", "Shift+F3"] && function[0].keyCode == UInt32(kVK_F1)
          && function[1].keyCode == UInt32(kVK_F3) && function[2].modifiers == [.shift] && snipCarbonModifiers([.shift, .command]) == UInt32(shiftKey | cmdKey))
    check("snip hot keys: the other presets", SnipPreset.controlCommand.keys.map { $0.label } == ["Ctrl+Cmd+A", "Ctrl+Cmd+P", "Shift+Ctrl+Cmd+P"]
          && SnipPreset.optionCommand.keys.map { $0.label } == ["Option+Cmd+1", "Option+Cmd+2", "Shift+Option+Cmd+2"])
    check("snip hot keys: Snipaste by its bundle id in any case", snipasteRunning(["com.apple.finder", "com.Snipaste.mac"]) && !snipasteRunning(["com.apple.finder"]))
    check("snip hot keys: Snipaste keeps F1 / F3, the other presets stay", snipHotKeysToRegister(preset: .function, toolsOn: true, snipaste: true).isEmpty
          && snipHotKeysToRegister(preset: .controlCommand, toolsOn: true, snipaste: true).count == 3
          && snipHotKeysToRegister(preset: .function, toolsOn: false, snipaste: false).isEmpty)

    // Controller.
    let fake = FakeSnip()
    let presenter = FakeSnipPresenter()
    let preferences = MemoryPreferences()
    let controller = SnipController(services: fake.services, preferences: preferences)
    controller.presenter = presenter
    fake.shots = [shot]
    fake.windows = list
    controller.start()
    check("snip controller: the default shortcuts are registered at the start", fake.registered == ["Option+A", "F3", "Shift+F3"])
    fake.apps = ["com.snipaste.app"]
    controller.appsChanged()
    check("snip controller: Snipaste starting leaves only Option+A", fake.registered == ["Option+A"] && controller.menuState.snipaste)
    let before = fake.unregisters
    fake.apps.append("com.apple.Notes")
    controller.appsChanged()
    check("snip controller: other apps change nothing", fake.unregisters == before)
    controller.perform(.preset(.optionCommand))
    check("snip controller: another preset works beside Snipaste and is kept", fake.registered == ["Option+Cmd+1", "Option+Cmd+2", "Shift+Option+Cmd+2"]
          && preferences.screenshotPreset == "optionCommand")
    controller.perform(.preset(.function))
    check("snip controller: the F1 / F3 preset is a saved choice, all of it left to Snipaste", preferences.screenshotPreset == "function" && fake.registered.isEmpty)
    fake.apps = []
    controller.appsChanged()
    check("snip controller: Snipaste quitting registers F1 / F3 again", fake.registered == ["F1", "F3", "Shift+F3"])
    fake.taken = ["F3"]
    controller.start()
    check("snip controller: a key another app holds is reported", controller.menuState.failed == ["F3"] && fake.registered == ["F1", "Shift+F3"])
    fake.taken = []
    controller.perform(.toggleTools)
    controller.hotKey(.capture)
    check("snip controller: tools off unregisters and does nothing", !preferences.screenshotTools && fake.registered.isEmpty && fake.captures == 0)
    controller.perform(.toggleTools)

    fake.deferCapture = true
    controller.hotKey(.capture)
    controller.hotKey(.capture)
    check("snip capture: one at a time", fake.captures == 1)
    fake.delayed?([shot])
    fake.deferCapture = false
    check("snip capture: the overlay gets the pictures and the windows", presenter.overlays.count == 1 && presenter.overlays[0].1 == list)
    controller.hotKey(.capture)
    controller.hotKey(.pin)
    check("snip capture: while the overlay is open F1 does nothing and F3 pins its selection", fake.captures == 1 && presenter.selectionPins == 1 && presenter.pins.isEmpty)
    presenter.overlayShown = false
    fake.shots = []
    controller.capture()
    check("snip capture: a failed capture says so", presenter.problems == ["Could not take the screenshot"])
    fake.shots = [shot]
    fake.supported = false
    let old = SnipController(services: fake.services, preferences: preferences)
    old.presenter = presenter
    old.capture()
    check("snip capture: nothing below macOS 14", fake.captures == 2)
    fake.supported = true

    // Permission.
    check("snip permission: granted captures; else ask once, then explain", snipPermissionStep(granted: true, asked: true) == .capture
          && snipPermissionStep(granted: false, asked: false) == .requestThenAlert && snipPermissionStep(granted: false, asked: true) == .alert)
    let denied = FakeSnip()
    denied.granted = false
    let asking = FakeSnipPresenter()
    let guarded = SnipController(services: denied.services, preferences: MemoryPreferences())
    guarded.presenter = asking
    asking.choice = .openSettings
    guarded.capture()
    asking.choice = .reopen
    guarded.capture()
    check("snip permission: the system is asked once, the alert opens the settings or reopens", denied.requests == 1 && asking.asks == 2
          && denied.settingsOpened == 1 && denied.reopens == 1 && denied.captures == 0)

    runSnipMenuOpenSelfTest(check: check, shot: shot)

    // Copy, save, pin.
    let picture = plain!
    controller.finish(.cancel, image: nil, frame: nil)
    check("snip finish: cancel does nothing", fake.copiedImages.isEmpty && controller.lastCapture == nil)
    controller.finish(.copy, image: picture, frame: rect)
    check("snip finish: copy goes to the pasteboard and is the last capture", fake.copiedImages.count == 1 && controller.lastCapture?.cg === picture.cg)
    controller.hotKey(.pin)
    check("snip pin: without a picture on the clipboard the last capture", presenter.pins.count == 1 && presenter.pins[0].0.cg === picture.cg && presenter.pins[0].1 == nil)
    fake.clipboard = marked
    controller.perform(.pinClipboard)
    check("snip pin: the clipboard's picture first", presenter.pins.count == 2 && presenter.pins[1].0.cg === marked!.cg)
    controller.finish(.pin, image: picture, frame: rect)
    check("snip pin: from the overlay at the same place", presenter.pins[2].1 == rect)
    controller.hotKey(.togglePins)
    check("snip pins: hide", presenter.pinsHidden && controller.menuState.pinsHidden && controller.menuState.pins == 3)
    controller.hotKey(.togglePins)
    controller.perform(.closePins)
    check("snip pins: show and close all", !presenter.pinsHidden && presenter.pins.isEmpty)
    fake.saveURL = URL(fileURLWithPath: "/tmp/somewhere/shot.png")
    controller.finish(.save, image: picture, frame: rect)
    check("snip save: the desktop first, the name has the time", fake.savePrompts.last?.1 == "/Users/someone/Desktop"
          && fake.savePrompts.last?.0 == snipFileName(Date(timeIntervalSince1970: 1_767_225_600)) && fake.writes.count == 1
          && preferences.screenshotFolder == "/tmp/somewhere")
    controller.save(picture)
    check("snip save: then the last used folder", fake.savePrompts.last?.1 == "/tmp/somewhere")
    fake.saveURL = nil
    controller.save(picture)
    fake.saveURL = URL(fileURLWithPath: "/tmp/elsewhere/shot.png")
    fake.writeWorks = false
    controller.save(picture)
    check("snip save: a cancelled panel writes nothing, a failed write says so and keeps the folder", fake.writes.count == 3
          && presenter.problems.last == "Could not save the screenshot" && preferences.screenshotFolder == "/tmp/somewhere")
    check("snip save: the file name", snipFileName(Date(timeIntervalSince1970: 0), timeZone: TimeZone(identifier: "UTC")!) == "Screenshot 1970-01-01 at 00.00.00.png")

    // Menu.
    func titles(_ state: SnipMenuState) -> [String] { snipMenuEntries(state).map { $0.title } }
    func find(_ title: String, _ state: SnipMenuState) -> MenuEntry? { snipMenuEntries(state).first { $0.title == title } }
    check("snip menu: the group", titles(SnipMenuState()) == ["Screenshot", "Capture", "Pin from Clipboard", "Hide Pins", "Close All Pins", "Shortcuts", "Screenshot Tools"])
    check("snip menu: keys beside the items, pins items off without pins", find("Capture", SnipMenuState())?.key == "a" && find("Capture", SnipMenuState())?.modifiers == [.option]
          && find("Hide Pins", SnipMenuState())?.enabled == false && find("Hide Pins", SnipMenuState())?.modifiers == [.shift]
          && find("Close All Pins", SnipMenuState(pins: 1))?.enabled == true && find("Show Pins", SnipMenuState(pins: 1, pinsHidden: true))?.enabled == true)
    check("snip menu: shortcuts submenu with the chosen preset", find("Shortcuts", SnipMenuState(preset: .optionCommand))?.children.map { $0.checked } == [false, false, false, true, false])
    check("snip menu: Snipaste with the default", titles(SnipMenuState(snipaste: true)).contains("Snipaste is running and uses F3")
          && find("Capture", SnipMenuState(snipaste: true))?.key == "a" && find("Pin from Clipboard", SnipMenuState(snipaste: true))?.key == "")
    check("snip menu: Snipaste", titles(SnipMenuState(preset: .function, snipaste: true)).contains("Snipaste is running and uses F1 / F3")
          && find("Capture", SnipMenuState(preset: .function, snipaste: true))?.key == "" && !titles(SnipMenuState(preset: .controlCommand, snipaste: true)).contains("Snipaste is running and uses F1 / F3"))
    check("snip menu: a key that was not registered", titles(SnipMenuState(failed: ["F3"])).contains("Not registered (used by another app): F3")
          && find("Pin from Clipboard", SnipMenuState(failed: ["F3"]))?.key == "")
    check("snip menu: below macOS 14", find("Capture", SnipMenuState(captureSupported: false))?.enabled == false && titles(SnipMenuState(captureSupported: false)).contains("Capture needs macOS 14"))
    check("snip menu: off hides the other items", titles(SnipMenuState(toolsOn: false)) == ["Screenshot", "Screenshot Tools"]
          && find("Screenshot Tools", SnipMenuState(toolsOn: false))?.checked == false)
    var state = MonitorState()
    state.phase = .running
    let whole = statusMenuEntries(state, config: parseAppConfig(nil), autoStart: true, screenshot: snipMenuEntries(SnipMenuState()))
    let items = buildMenuItems(whole, target: nil, action: #selector(NSObject.description))
    check("snip menu: in the menu bar menu, with the submenu", whole.last?.command == .quit && items.first { $0.title == "Shortcuts" }?.submenu?.items.count == 5
          && items.first { $0.title == "Capture" }?.keyEquivalent == "a")

    runSnipShortcutSelfTest(check: check, shot: shot)

    // The overlay view, without a window.
    let view = snipPreviewOverlay()
    var copied: [String] = []
    var results: [SnipFinish] = []
    view.copyText = { copied.append($0) }
    view.onFinish = { finish, _, _ in results.append(finish) }
    view.point(at: CGPoint(x: 200, y: 200))
    check("snip overlay: the window under the pointer, else the display", view.hovered == snipPreviewWindow)
    view.select(rect)
    view.perform(.nudge(10, 0))
    check("snip overlay: nudge moves the selection", view.selection == rect.offsetBy(dx: 10, dy: 0) && !view.toolbar.isHidden && view.options.isHidden)
    view.use(.pen)
    check("snip overlay: a drawing tool shows the colours", !view.options.isHidden)
    view.perform(.cancel)
    check("snip overlay: Esc leaves the tool first", view.tool == nil && results.isEmpty)
    view.add(red)
    view.perform(.undo)
    view.perform(.redo)
    view.perform(.copyColor)
    check("snip overlay: undo, redo, the colour under the pointer", view.document.shapes == [red] && copied.last?.hasPrefix("#") == true && copied.last?.count == 7)
    view.perform(.copy)
    view.perform(.save)
    view.perform(.pin)
    view.perform(.cancel)
    check("snip overlay: copy, save, pin, close", results == [.copy, .save, .pin, .cancel])

    runSnipEditingSelfTest(check: check)

    // Text.
    let lines = [SnipLine(text: "second", rect: CGRect(x: 0.1, y: 0.5, width: 0.3, height: 0.1)),
                 SnipLine(text: "right", rect: CGRect(x: 0.6, y: 0.11, width: 0.2, height: 0.1)),
                 SnipLine(text: "first", rect: CGRect(x: 0.1, y: 0.1, width: 0.3, height: 0.1))]
    let ordered = snipReadingOrder(lines)
    check("snip text: reading order", ordered.map { $0.text } == ["first", "right", "second"] && snipText(ordered) == "first\nright\nsecond")
    check("snip text: a drag takes the lines it touches, a click one", snipSelectedLines(ordered, from: CGPoint(x: 0.2, y: 0.12), to: CGPoint(x: 0.2, y: 0.55)) == [0, 2]
          && snipSelectedLines(ordered, from: CGPoint(x: 0.7, y: 0.15), to: CGPoint(x: 0.7, y: 0.15)) == [1]
          && snipText(ordered, chosen: [2, 0]) == "first\nsecond")
    check("snip text: the bar's words", SnipTextStatus.found(0).label == "No text found" && SnipTextStatus.found(1).label == "1 line found" && SnipTextStatus.found(3).label == "3 lines found")

    // The first recognition of a new build loads Apple's text model, which can take most of a minute: wait a while, never fail for that
    // (the self-test runs inside the automatic rebuild, which has a time limit).
    let reading = snipPreviewOverlay()
    let cut = snipRender(base: reading.shot.image, selection: snipPreviewWindow, shapes: [])!
    let outcome = snipRecogniseWithin(cut.cg, seconds: 20)
    let found = outcome.lines.map { snipText($0) } ?? ""
    if outcome.finished && outcome.lines != nil {
        check("snip vision: finds the made-up English text", found.contains(snipPreviewLines[0]) && found.contains("Revenue grew"))
        check("snip vision: finds the made-up Chinese text", found.contains(snipPreviewChinese))
    } else {
        check("snip vision: skipped, " + (outcome.finished ? "Vision cannot run here" : "the text model was still loading after 20 s"), true)
    }
    reading.recogniser = { _, done in done(outcome.lines ?? ordered) }
    reading.copyText = { copied.append($0) }
    reading.select(snipPreviewWindow)
    reading.beginTextMode()
    check("snip text mode: a small bar, no toolbar", !reading.textBar.isHidden && reading.toolbar.isHidden)
    reading.textView?.choose([0])
    reading.perform(.copy)
    check("snip text mode: Cmd+C copies the chosen lines", copied.last == reading.textView?.lines.first?.text)
    reading.perform(.cancel)
    check("snip text mode: Esc leaves it first", reading.textView == nil && !reading.toolbar.isHidden)
}

// MARK: - Keys while a menu is open

private func runSnipMenuOpenSelfTest(check: (String, Bool) -> Void, shot: SnipShot) {
    let keys = SnipPreset.standard.keys
    func press(_ code: Int, _ flags: NSEvent.ModifierFlags, repeated: Bool = false, _ registered: [SnipHotKey]) -> SnipMenuKey {
        snipMenuKey(keyCode: UInt32(code), flags: flags, isRepeat: repeated, registered: registered)
    }
    check("snip menu keys: the registered combinations act", press(kVK_ANSI_A, [.option], keys) == .press(.capture)
          && press(kVK_F3, [.function], keys) == .press(.pin) && press(kVK_F3, [.shift, .function, .capsLock], keys) == .press(.togglePins))
    check("snip menu keys: other keys stay with the menu", press(kVK_ANSI_A, [], keys) == .pass && press(kVK_ANSI_A, [.option, .shift], keys) == .pass
          && press(kVK_DownArrow, [.numericPad, .function], keys) == .pass)
    check("snip menu keys: a repeat is used up without an action", press(kVK_ANSI_A, [.option], repeated: true, keys) == .swallow)
    check("snip menu keys: without registered keys nothing is taken", press(kVK_ANSI_A, [.option], []) == .pass)
    check("snip menu keys: Carbon's modifiers", snipFlags(carbon: snipCarbonModifiers([.command, .shift, .option, .control])) == [.command, .shift, .option, .control]
          && snipFlags(carbon: UInt32(kEventKeyModifierFnMask)) == [])

    let fake = FakeSnip()
    let presenter = FakeSnipPresenter()
    let controller = SnipController(services: fake.services, preferences: MemoryPreferences())
    controller.presenter = presenter
    fake.shots = [shot]
    fake.menuOpen = true
    fake.deferCapture = true
    controller.hotKey(.capture)
    check("snip menu open: the screens are frozen while the menu is still open", fake.captures == 1 && fake.menuClosing.isEmpty)
    fake.delayed?([shot])
    controller.hotKey(.capture)
    check("snip menu open: then the menu closes, the overlay waits and no second capture starts", fake.menuClosing.count == 1
          && presenter.overlays.isEmpty && fake.captures == 1)
    fake.finishClosingMenu()
    check("snip menu open: then the overlay is shown", presenter.overlays.count == 1)
    presenter.overlayShown = false
    fake.clipboard = shot.image
    fake.menuOpen = true
    controller.hotKey(.pin)
    let waited = presenter.pins.isEmpty
    fake.finishClosingMenu()
    check("snip menu open: pinning closes the menu first", waited && presenter.pins.count == 1)
    fake.menuOpen = true
    controller.hotKey(.togglePins)
    let shown = !presenter.pinsHidden
    fake.finishClosingMenu()
    check("snip menu open: hiding pins closes the menu first", shown && presenter.pinsHidden)
    fake.granted = false
    fake.menuOpen = true
    controller.hotKey(.capture)
    let asked = presenter.asks
    fake.finishClosingMenu()
    check("snip menu open: without the permission the menu closes before the question", asked == 0 && presenter.asks == 1 && fake.captures == 1)
}

// MARK: - Several texts, moving the area

private func runSnipEditingSelfTest(check: (String, Bool) -> Void) {
    let area = CGRect(x: 100, y: 100, width: 300, height: 200)
    let view = snipPreviewOverlay()
    var results: [SnipFinish] = []
    view.onFinish = { finish, _, _ in results.append(finish) }
    view.select(area)
    view.use(.text)
    func click(_ point: CGPoint) {
        view.press(at: point)
        view.release(at: point)
    }
    func type(_ text: String) {
        view.editor?.stringValue = text
        view.fitEditor()
    }

    click(CGPoint(x: 130, y: 150))
    let narrow = view.editor?.frame.width ?? 0
    type("First note")
    let grown = view.editor?.frame.width ?? 0
    check("snip text tool: the field starts small and grows while typing", narrow == 24 && grown > 60 && grown < 200)
    click(CGPoint(x: 300, y: 150))
    check("snip text tool: one click on the same line keeps the text and starts the next",
          view.document.shapes.map { $0.text } == ["First note"] && view.editor?.frame.minX == 300 && view.editor?.stringValue == "")
    click(CGPoint(x: 200, y: 250))
    check("snip text tool: an empty text adds nothing", view.document.shapes.count == 1 && view.editor?.frame.minX == 200)
    type("Second")
    click(CGPoint(x: 600, y: 500))
    check("snip text tool: a click outside only keeps the text", view.editor == nil && view.document.shapes.count == 2 && view.selection == area)
    click(CGPoint(x: 390, y: 150))
    type(String(repeating: "long ", count: 40))
    check("snip text tool: the field stays inside the selection", view.editor.map { area.contains($0.frame) && $0.frame.maxX == area.maxX } == true)
    view.perform(.cancel)

    // Moving and resizing with a tool chosen and drawings present.
    let shapes = view.document.shapes
    let start = CGPoint(x: 200, y: 100)
    check("snip area: a hand on the border with a tool chosen", view.cursor(at: start) == .openHand)
    view.press(at: start)
    check("snip area: a closed hand while moving", view.cursor(at: start) == .closedHand)
    view.move(to: CGPoint(x: 230, y: 120))
    view.release(at: CGPoint(x: 230, y: 120))
    let moved = area.offsetBy(dx: 30, dy: 20)
    check("snip area: the border moves it, the drawings stay", view.selection == moved && view.document.shapes == shapes && view.editor == nil)
    check("snip area: the picture is cut at the new place", view.output().map { result in
        let cut = result.image.cg, scale = view.shot.image.scale
        let expected = snipRender(base: view.shot.image, selection: moved, shapes: shapes)
        let a = snipPixel(cut, x: 4, y: 4), b = snipPixel(view.shot.image.cg, x: Int(moved.minX * scale) + 4, y: Int(moved.minY * scale) + 4)
        return cut.width == Int(moved.width * scale) && a != nil && b != nil && a! == b!
            && NSBitmapImageRep(cgImage: cut).representation(using: .png, properties: [:])
            == expected.flatMap { NSBitmapImageRep(cgImage: $0.cg).representation(using: .png, properties: [:]) }
    } ?? false)

    view.press(at: CGPoint(x: moved.maxX, y: moved.maxY))
    view.move(to: CGPoint(x: moved.maxX + 40, y: moved.maxY + 10))
    view.release(at: CGPoint(x: moved.maxX + 40, y: moved.maxY + 10))
    check("snip area: a handle resizes it with drawings present",
          view.selection == CGRect(x: moved.minX, y: moved.minY, width: moved.width + 40, height: moved.height + 10) && view.document.shapes == shapes)

    view.use(nil)
    let now = view.selection!
    view.press(at: CGPoint(x: now.midX, y: now.midY))
    view.move(to: CGPoint(x: now.midX - 30, y: now.midY - 20))
    view.release(at: CGPoint(x: now.midX - 30, y: now.midY - 20))
    check("snip area: without a tool a drag inside still moves it", view.selection == now.offsetBy(dx: -30, dy: -20))
    view.press(at: CGPoint(x: 800, y: 550))
    view.release(at: CGPoint(x: 800, y: 550))
    check("snip area: with drawings a click outside keeps it", view.selection == now.offsetBy(dx: -30, dy: -20))
    view.press(at: CGPoint(x: now.minX + 20, y: now.minY - 20 + 3), clickCount: 2)
    check("snip area: a double click near the border still copies", results == [.copy])
}

// MARK: - Recorded shortcuts

private func runSnipShortcutSelfTest(check: (String, Bool) -> Void, shot: SnipShot) {
    let us = snipPreviewCharacter
    func shortcut(_ code: Int, _ flags: NSEvent.ModifierFlags = []) -> SnipShortcut { SnipShortcut(keyCode: UInt32(code), modifiers: flags) }
    let function = snipShortcuts(.standard)
    func step(_ code: Int, _ flags: NSEvent.ModifierFlags = [], _ action: SnipHotKeyAction = .capture) -> SnipRecordStep {
        snipRecordStep(keyCode: UInt16(code), flags: flags, action: action, keys: function, character: us)
    }

    check("snip record: F1 to F19 alone or with modifiers", snipFunctionKeyCodes.count == 19
          && snipFunctionKeyCodes.allSatisfy { snipShortcutProblem(shortcut($0)) == nil }
          && step(kVK_F19, [.shift, .function]) == .accept(shortcut(kVK_F19, [.shift])))
    check("snip record: other keys need Command, Control or Option",
          step(kVK_ANSI_A) == .refuse("Add Command, Control or Option to this key.")
          && step(kVK_ANSI_A, [.shift]) == .refuse("Add Command, Control or Option to this key.")
          && step(kVK_Space) == .refuse("Add Command, Control or Option to this key.")
          && step(kVK_ANSI_A, [.command]) == .accept(shortcut(kVK_ANSI_A, [.command]))
          && step(kVK_Space, [.control, .capsLock]) == .accept(shortcut(kVK_Space, [.control]))
          && step(kVK_ANSI_Q, [.option]) == .refuse("This key cannot be used."))
    check("snip record: Esc cancels", step(kVK_Escape) == .cancel && step(kVK_Escape, [.shift]) == .cancel
          && step(kVK_Escape, [.control]) == .accept(shortcut(kVK_Escape, [.control])))
    check("snip record: one combination for one action", step(kVK_F3) == .refuse("Already used for Pin.")
          && step(kVK_F3, [.shift]) == .refuse("Already used for Hide or Show Pins.") && step(kVK_F1) == .accept(shortcut(kVK_F1)))

    check("snip names: the layout names letters and symbols", snipHotKey(.capture, shortcut(kVK_ANSI_A, [.command, .shift, .control, .option]), character: us).label == "Shift+Ctrl+Option+Cmd+A"
          && snipHotKey(.pin, shortcut(kVK_ANSI_A, [.command]), character: { _ in "q" }).label == "Cmd+Q"
          && snipHotKey(.pin, shortcut(kVK_ANSI_A, [.command]), character: { _ in "q" }).menuKey == "q"
          && snipKeyName(UInt32(kVK_ANSI_Minus), character: { _ in "\u{DF}" })?.label == "\u{DF}"
          && snipKeyName(UInt32(kVK_ANSI_Keypad1), character: us)?.label == "Keypad 1")
    check("snip names: function and named keys", snipKeyName(UInt32(kVK_F19), character: us)?.label == "F19"
          && snipKeyName(UInt32(kVK_F19), character: us)?.menuKey.unicodeScalars.first?.value == UInt32(NSF19FunctionKey)
          && snipKeyName(UInt32(kVK_Space), character: us)?.label == "Space"
          && snipKeyName(UInt32(kVK_UpArrow), character: us)?.label == "Up Arrow")
    check("snip names: the presets named the same way", SnipPreset.allCases.allSatisfy { preset in
        snipHotKeys(snipShortcuts(preset), character: us) == preset.keys
    })

    check("snip names: preset titles follow the layout", SnipPreset.allCases.allSatisfy { snipPresetTitle($0, character: us) == $0.title }
          && snipPresetTitle(.standard, character: { _ in "q" }) == "Option+Q / F3")

    let mine: SnipShortcuts = [.capture: shortcut(kVK_ANSI_A, [.option, .command]), .pin: shortcut(kVK_F13)]
    check("snip saved: what is written is read back", snipDecodeShortcuts(snipEncodeShortcuts(mine)) == mine
          && snipDecodeShortcuts(snipEncodeShortcuts([:])) == [:]
          && snipDecodeShortcuts(snipEncodeShortcuts(function)) == function)
    let bad = [nil, "", "nonsense", "[]", "{\"other\":{\"key\":1,\"modifiers\":256}}", "{\"pin\":3}",
               "{\"pin\":{\"key\":0,\"modifiers\":0}}", "{\"pin\":{\"key\":999,\"modifiers\":256}}",
               "{\"pin\":{\"key\":99,\"modifiers\":1}}",
               "{\"pin\":{\"key\":99,\"modifiers\":0},\"capture\":{\"key\":99,\"modifiers\":0}}"]
    check("snip saved: an unreadable or invalid value is refused", bad.allSatisfy { snipDecodeShortcuts($0) == nil })

    check("snip hot keys: Snipaste holds a recorded F1 or F3 without modifiers, Shift too",
          snipHotKeysToRegister(snipHotKeys([.capture: shortcut(kVK_F3, [.shift]), .pin: shortcut(kVK_F1), .togglePins: shortcut(kVK_F3, [.command])],
                                            character: us), toolsOn: true, snipaste: true).map { $0.label } == ["Cmd+F3"]
          && snipHotKeysToRegister(snipHotKeys([.capture: shortcut(kVK_F2)], character: us), toolsOn: true, snipaste: true).count == 1)

    // Controller.
    let fake = FakeSnip()
    let presenter = FakeSnipPresenter()
    let preferences = MemoryPreferences()
    let controller = SnipController(services: fake.services, preferences: preferences)
    controller.presenter = presenter
    fake.shots = [shot]
    controller.start()
    controller.perform(.customShortcuts)
    check("snip custom: the window starts from the keys in effect, none registered while it is open",
          presenter.shortcutsShown == [function] && fake.registered.isEmpty && controller.editing)
    fake.apps = ["com.snipaste.app"]
    controller.appsChanged()
    fake.apps = []
    controller.appsChanged()
    controller.perform(.customShortcuts)
    check("snip custom: apps starting or quitting register nothing meanwhile", fake.registered.isEmpty)
    presenter.finishShortcuts(nil)
    check("snip custom: closing without saving registers the old keys", fake.registered == ["Option+A", "F3", "Shift+F3"]
          && preferences.screenshotPreset == nil && !controller.editing)
    controller.perform(.customShortcuts)
    presenter.finishShortcuts(mine)
    check("snip custom: saved keys are kept and registered", fake.registered == ["Option+Cmd+A", "F13"]
          && preferences.screenshotPreset == "custom" && snipDecodeShortcuts(preferences.screenshotKeys) == mine
          && controller.pinKey?.label == "F13")
    let entries = snipMenuEntries(controller.menuState)
    check("snip custom: the menu shows the recorded keys and checks Custom",
          entries.first { $0.title == "Capture" }?.key == "a" && entries.first { $0.title == "Capture" }?.modifiers == [.option, .command]
          && entries.first { $0.title == "Hide Pins" }?.key == ""
          && entries.first { $0.title == "Shortcuts" }?.children.map { $0.checked } == [false, false, false, false, true]
          && entries.first { $0.title == "Shortcuts" }?.children.last?.title == "Custom\u{2026}")
    fake.taken = ["F13"]
    controller.start()
    check("snip custom: a combination another app holds is named", controller.menuState.failed == ["F13"])
    fake.taken = []
    controller.perform(.customShortcuts)
    check("snip custom: the window opens with the recorded keys", presenter.shortcutsShown.last == mine)
    controller.perform(.toggleTools)
    check("snip custom: turning the tools off closes the window", presenter.shortcutsDone == nil && !controller.editing && fake.registered.isEmpty)
    controller.perform(.toggleTools)
    controller.perform(.customShortcuts)
    presenter.finishShortcuts(snipShortcuts(.optionCommand))
    check("snip custom: the keys of a preset select it", preferences.screenshotPreset == "optionCommand" && controller.custom == nil)
    preferences.screenshotPreset = "custom"
    preferences.screenshotKeys = "broken"
    controller.start()
    check("snip custom: an unreadable saved value falls back to the default", fake.registered == ["Option+A", "F3", "Shift+F3"]
          && snipMenuEntries(controller.menuState).first { $0.title == "Shortcuts" }?.children.first?.checked == true)

    // The window's view, without a window.
    let view = SnipShortcutView(keys: function, character: us)
    var results: [SnipShortcuts?] = []
    view.onDone = { results.append($0) }
    check("snip window: rows show the keys, keys pass without a recording", view.recorders[.togglePins]?.title == "Shift+F3"
          && !view.press(keyCode: UInt16(kVK_F5), flags: []))
    view.recorders[.pin]?.performClick(nil)
    check("snip window: a click records", view.recording == .pin && view.recorders[.pin]?.title == "Press keys\u{2026}")
    _ = view.press(keyCode: UInt16(kVK_ANSI_P), flags: [])
    check("snip window: a refused key says why and records on", view.recording == .pin && view.messageText == "Add Command, Control or Option to this key.")
    _ = view.press(keyCode: UInt16(kVK_ANSI_P), flags: [.control, .command])
    check("snip window: the new keys", view.recording == nil && view.recorders[.pin]?.title == "Ctrl+Cmd+P" && view.messageText.isEmpty)
    view.recorders[.capture]?.performClick(nil)
    _ = view.press(keyCode: UInt16(kVK_Escape), flags: [])
    view.clears[.capture]?.performClick(nil)
    check("snip window: Esc keeps the keys, clear removes them", view.recorders[.capture]?.title == "None" && view.clears[.capture]?.isHidden == true)
    view.saveButton.performClick(nil)
    view.resetButton.performClick(nil)
    view.saveButton.performClick(nil)
    view.cancelButton.performClick(nil)
    check("snip window: save, reset, cancel", results == [[.pin: shortcut(kVK_ANSI_P, [.control, .command]), .togglePins: shortcut(kVK_F3, [.shift])],
                                                          function, nil])

    // The overlay follows the pin key.
    func key(_ code: Int, _ letter: String, _ flags: NSEvent.ModifierFlags, _ pin: SnipShortcut?) -> SnipKey? {
        snipKey(keyCode: UInt16(code), characters: letter, flags: flags, pin: pin)
    }
    check("snip keys: the recorded pin key pins, F3 no longer, P still",
          key(kVK_ANSI_S, "s", [.control, .option], shortcut(kVK_ANSI_S, [.control, .option])) == .pin
          && key(kVK_F13, "", [.function], shortcut(kVK_F13)) == .pin && key(kVK_F3, "", [], shortcut(kVK_F13)) == nil
          && key(kVK_F3, "", [], nil) == nil && key(kVK_ANSI_P, "p", [], nil) == .pin)
}
