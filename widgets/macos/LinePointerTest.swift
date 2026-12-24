// T-Attention desktop widget: the --self-test checks of LinePointer.swift. See main.swift for the overview and the build.
import AppKit

/// Stands in for UserDefaults.
private final class MemoryPlaceStore: PlaceStore {
    var values: [String: Any] = [:]
    func object(forKey key: String) -> Any? { values[key] }
    func set(_ value: Any?, forKey key: String) { values[key] = value }
    func removeObject(forKey key: String) { values[key] = nil }
}

/// Clicks passing through the line, the hover from outside, the panel's drag area and "...". The pointer is simulated;
/// no monitor is installed and no window is put on screen.
func linePointerSelfTest(_ check: (String, Bool) -> Void) {
    check("pass through: on unless turned off", WindowPrefs().linePassThrough
          && decodeWindowPrefs(Data("{}".utf8))?.linePassThrough == true
          && decodeWindowPrefs(Data("{\"line_pass_through\":false}".utf8))?.linePassThrough == false)

    var options = WidgetOptions()
    options.offscreen = true
    let window = WidgetController(api: WidgetAPI(base: "http://127.0.0.1:1", token: "t"), parentPID: nil, options: options)
    let store = MemoryPlaceStore()
    window.placeStore = store
    window.requestHook = { _, _ in }
    window.openURL = { _ in }
    window.announce = { _ in }
    var menus: [[String]] = []
    window.hover.showMenu = { menu, _ in menus.append(menu.items.map { $0.title }) }
    window.lineScreens = {
        [LineScreen(key: "uuid:A", frame: NSRect(x: 0, y: 0, width: 1440, height: 900),
                    visible: NSRect(x: 0, y: 0, width: 1440, height: 875))]
    }
    window.restoreLine()
    window.loadForTest(sampleList())
    window.startPreferences()
    var held = false  // not the real buttons: the person may be holding one while this runs
    window.hover.buttonsDown = { held }
    func run(_ seconds: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
    func wait() { run(hideDelay + 0.2) }
    func rest() { run(hoverDwell + 0.15) }
    let line = NSPoint(x: window.testWidgetFrame.midX, y: window.testWidgetFrame.midY)
    let away = NSPoint(x: 700, y: 100)

    check("pass through: at rest the line's window ignores the mouse", window.widget.ignoresMouseEvents)
    check("pass through: no monitor offscreen", window.hover.monitors.isEmpty)
    window.widgetRoot?.onEnter()
    check("pass through: the tracking area is not the hover", !window.detailShown)
    window.pointerMoved(to: line, buttonsDown: true)
    check("hover: a button held down opens nothing", !window.detailShown)
    window.pointerMoved(to: line, buttonsDown: false)
    check("dwell: nothing opens at once", !window.detailShown)
    run(hoverDwell / 2)
    window.pointerMoved(to: away, buttonsDown: false)
    rest()
    check("dwell: crossing the line opens nothing", !window.detailShown)
    window.pointerMoved(to: line, buttonsDown: false)
    run(hoverDwell / 2)
    window.pointerMoved(to: line, buttonsDown: true)  // a click through the line
    rest()
    check("dwell: a press stops it", !window.detailShown)
    window.pointerMoved(to: line, buttonsDown: false)
    held = true
    rest()
    check("dwell: nothing opens with a button down at its end", !window.detailShown)
    held = false
    window.pointerMoved(to: line, buttonsDown: false)
    rest()
    check("hover: released and resting on the line, the panel opens", window.detailShown)
    let inPanel = NSPoint(x: window.testDetailFrame.midX, y: window.testDetailFrame.midY)
    window.pointerMoved(to: inPanel, buttonsDown: false)
    wait()
    check("hover: from the line into the panel keeps it open", window.detailShown)
    window.pointerMoved(to: line, buttonsDown: false)
    window.pointerMoved(to: away, buttonsDown: false)
    check("hover: leaving does not close at once", window.detailShown)
    window.pointerMoved(to: line, buttonsDown: false)
    wait()
    check("hover: coming back in time keeps it", window.detailShown)
    window.pointerMoved(to: away, buttonsDown: false)
    wait()
    check("hover: away from both it closes after the delay", !window.detailShown)

    // The title row.
    window.pointerMoved(to: line, buttonsDown: false)
    rest()
    guard let root = window.detailRoot else { return check("title row: the panel", false) }
    root.layoutSubtreeIfNeeded()
    let handle = window.hover.handle
    let more = window.hover.moreButton
    func taken(_ view: NSView, _ point: NSPoint) -> NSView? {
        let inRoot = view.convert(point, to: root)
        return root.hitTest(root.superview.map { root.convert(inRoot, to: $0) } ?? inRoot)
    }
    check("title row: its left part is the drag area", taken(handle, NSPoint(x: 20, y: 15)) === handle)
    check("title row: the buttons take their clicks", window.testPlusHit && taken(more, NSPoint(x: 11, y: 11)) === more)
    check("title row: \"...\" is at the right of +, inside the row", more.frame.minX >= window.plusButton.frame.maxX
          && more.frame.maxX <= root.bounds.width && handle.frame.maxX <= window.partD.searchButton.frame.minX)
    check("title row: the line's words and how to move it",
          handle.toolTip == "\(window.testTooltip)\nDrag to move the line" && more.accessibilityLabel() == "More")
    more.performClick(nil)
    check("menu: \"...\" offers what the line's menu did", menus.last == ["Quit"]
          && window.widgetRoot?.menu?.items.map { $0.title } == ["Quit"])
    check("menu: a right click on the title row too",
          handle.menu(for: window.mouseEvent(.rightMouseDown, .zero))?.items.map { $0.title } == ["Quit"])

    // VoiceOver.
    menus = []
    check("VoiceOver: show menu on the line", window.widgetRoot?.accessibilityPerformShowMenu() == true && menus == [["Quit"]])
    window.hideDetail()
    check("VoiceOver: press on the line opens the panel and holds it",
          window.widgetRoot?.accessibilityPerformPress() == true && window.detailShown && window.testPinned && window.testHolding())
    window.unpinPanel()

    // Dragging the title row.
    window.showDetail()
    var pointer = NSPoint(x: window.testDetailFrame.minX + 40, y: window.testDetailFrame.maxY - 15)
    handle.pointerLocation = { pointer }
    let lineStart = window.testWidgetFrame.origin
    let panelStart = window.testDetailFrame.origin
    handle.mouseDown(with: window.mouseEvent(.leftMouseDown, .zero))
    pointer.x -= 2
    handle.mouseDragged(with: window.mouseEvent(.leftMouseDragged, .zero))
    check("drag: 2 pt is not a drag", window.testWidgetFrame.origin == lineStart && !window.dragging)
    pointer = NSPoint(x: 200, y: 400)
    let dx = pointer.x - (panelStart.x + 40)
    let dy = pointer.y - (panelStart.y + window.testDetailFrame.height - 15)
    handle.mouseDragged(with: window.mouseEvent(.leftMouseDragged, .zero))
    func near(_ a: NSPoint, _ b: NSPoint) -> Bool { abs(a.x - b.x) <= 1 && abs(a.y - b.y) <= 1 }
    check("drag: the line and the panel move together", near(window.testWidgetFrame.origin, NSPoint(x: lineStart.x + dx, y: lineStart.y + dy))
          && near(window.testDetailFrame.origin, NSPoint(x: panelStart.x + dx, y: panelStart.y + dy)) && window.testHolding())
    let centre = window.testWidgetFrame.midY
    handle.mouseUp(with: window.mouseEvent(.leftMouseUp, .zero))
    check("drag: the line snaps to the nearer edge at that height", window.testLineEdge == .left && window.testWidgetFrame.minX == 0
          && abs(window.testWidgetFrame.midY - centre) <= 1)
    check("drag: the place is remembered", store.values["line_edge"] as? String == "left" && store.values["line_display"] as? String == "uuid:A")
    check("drag: the panel is beside the line again", window.detailShown && !window.dragging
          && window.testDetailFrame.minX == window.testWidgetFrame.maxX + panelGap)

    // A form covers the title row's controls.
    _ = window.testOpenCreate()
    check("title row: hidden under a form", handle.isHidden && more.isHidden)
    window.testClose()
    check("title row: back after the form", !handle.isHidden && !more.isHidden)

    // No list: the panel still opens, with the reason and the menu.
    window.hideDetail()
    window.pointerMoved(to: away, buttonsDown: false)
    window.loadForTest(nil)
    window.pointerMoved(to: NSPoint(x: window.testWidgetFrame.midX, y: window.testWidgetFrame.midY), buttonsDown: false)
    rest()
    menus = []
    more.performClick(nil)
    check("problem state: the panel opens with the reason and \"...\"", window.detailShown && !more.isHidden && menus == [["Quit"]]
          && window.testLines.contains("Could not reach T-Agent") && handle.toolTip?.hasPrefix("Could not reach T-Agent\n") == true)

    // The switch off: the window takes the mouse again, as before.
    window.hideDetail()
    window.applyPrefs(WindowPrefs(linePassThrough: false))
    check("switch off: the line's window takes the mouse", !window.widget.ignoresMouseEvents)
    window.pointerMoved(to: away, buttonsDown: false)
    window.pointerMoved(to: NSPoint(x: window.testWidgetFrame.midX, y: window.testWidgetFrame.midY), buttonsDown: false)
    check("switch off: the simulated monitor does nothing", !window.detailShown)
    window.widgetRoot?.onEnter()
    check("switch off: the line's tracking area opens the panel at once", window.detailShown)
    let lineRoot = window.widgetRoot
    check("switch off: the line takes the press and has its menu", lineRoot?.hitTest(NSPoint(x: 8, y: 32)) === lineRoot
          && lineRoot?.menu?.items.map { $0.title } == ["Quit"])
    check("switch off: the panel keeps its drag area and \"...\"", !handle.isHidden && !more.isHidden)
    window.applyPrefs(WindowPrefs())
    check("switch on again: clicks pass through", window.widget.ignoresMouseEvents)
    // The global monitor cannot be installed: the line keeps the mouse, and /tick says why.
    var paths: [String] = []
    window.requestHook = { request, _ in paths.append(request.url?.query ?? "") }
    window.hideDetail()
    window.hover.installGlobal = { _, _ in nil }
    window.applyPrefs(WindowPrefs(linePassThrough: false))
    window.applyPrefs(WindowPrefs())
    check("no monitor: the line takes the mouse with the switch on", !window.widget.ignoresMouseEvents && window.hover.monitors.isEmpty)
    window.widgetRoot?.onEnter()
    check("no monitor: the tracking area is the hover", window.detailShown)
    window.sendTick(wantList: false)
    check("no monitor: /tick says the line is blocked", paths.last?.contains("line=blocked") == true)
    window.hover.installGlobal = nil
    window.applyPrefs(WindowPrefs(linePassThrough: false))
    window.applyPrefs(WindowPrefs())
    window.sendTick(wantList: false)
    check("no monitor: the switch off and on tries again", window.widget.ignoresMouseEvents && paths.last?.contains("line=blocked") == false)
    check("pointer: no window was put on screen", !window.testOnScreen)
}
