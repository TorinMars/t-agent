// T-Attention desktop widget: the --self-test checks and the pictures of ClipBubble.swift. See main.swift for the overview and the build.
import AppKit

/// Stands in for the Accessibility API and the key events: nothing here reaches another app or a pasteboard.
private final class FakePaster: ClipPaster {
    final class Field: ClipField {}
    var trusted = true
    var field: Field? = Field()
    var seen = true
    var pastes = 0
    var asked = 0
    func findField(_ done: @escaping (ClipField?) -> Void) { done(field) }
    func paste(into field: ClipField, _ done: @escaping (Bool) -> Void) {
        pastes += 1
        done(seen)
    }
    func askPermission() { asked += 1 }
    func postPaste() { pastes += 1 }
}

func clipBubbleSelfTest(_ check: (String, Bool) -> Void) {
    // The rules.
    let text = ClipArrival(id: "a", kind: "text", preview: "hello", device: "Pixel")
    check("clip: shown while the line is", clipShows(ClipConditions(clip: text)))
    check("clip: not without the line, the switch, a person at the screen, or beside the open panel",
          !clipShows(ClipConditions(lineShown: false, clip: text)) && !clipShows(ClipConditions(switchOn: false, clip: text))
          && !clipShows(ClipConditions(away: true, clip: text)) && !clipShows(ClipConditions(panelOpen: true, clip: text)))
    var old = text
    old.age = 6
    var blank = text
    blank.preview = ""
    var file = text
    file.kind = "file"
    check("clip: not an old, an empty or an unknown entry", !clipShows(ClipConditions(clip: old)) && !clipShows(ClipConditions(clip: blank))
          && !clipShows(ClipConditions(clip: file)))
    let t0 = Date(timeIntervalSince1970: 5_000_000)
    let running = ClipClock().released(t0)
    let held = running.held(t0.addingTimeInterval(2))
    check("clip clock: the time under the pointer does not count", running.remaining(t0.addingTimeInterval(2)) == 4
          && held.remaining(t0.addingTimeInterval(60)) == 4 && held.released(t0.addingTimeInterval(60)).remaining(t0.addingTimeInterval(61)) == 3)
    check("clip swipe: sideways by 24", clipSwiped(24, 5) && clipSwiped(-30, 0) && !clipSwiped(20, 0) && !clipSwiped(30, 40))
    check("clip outcome: pasted only when a field was seen to change", clipOutcome(copied: true, trusted: true, fieldFound: true, pasteSeen: true) == .pasted)
    check("clip outcome: else copied (no field, a refused paste, no permission)",
          clipOutcome(copied: true, trusted: true, fieldFound: false, pasteSeen: false) == .copied
          && clipOutcome(copied: true, trusted: true, fieldFound: true, pasteSeen: false) == .copied
          && clipOutcome(copied: true, trusted: false, fieldFound: true, pasteSeen: true) == .copied)
    check("clip outcome: nothing on the clipboard is said", clipOutcome(copied: false, trusted: true, fieldFound: true, pasteSeen: true) == .failed)
    check("clip permission: explained once", clipExplainsPermission(copied: true, trusted: false, explained: false)
          && !clipExplainsPermission(copied: true, trusted: false, explained: true) && !clipExplainsPermission(copied: true, trusted: true, explained: false)
          && !clipExplainsPermission(copied: false, trusted: false, explained: false))
    check("clip field: text roles and editable parts of a page", clipEditable(ClipFieldFacts(role: "AXTextArea")) && clipEditable(ClipFieldFacts(role: "AXTextField"))
          && clipEditable(ClipFieldFacts(role: "AXGroup", takesSelectedText: true)))
    check("clip field: not a button, a disabled field or this window", !clipEditable(ClipFieldFacts(role: "AXButton"))
          && !clipEditable(ClipFieldFacts(role: "AXTextField", enabled: false)) && !clipEditable(ClipFieldFacts(role: "AXTextField", ownWindow: true)))
    check("clip paste: seen by the caret, the selection or the length", clipPasteSeen(before: ClipFieldMark(location: 1, selected: 0), after: ClipFieldMark(location: 6, selected: 0))
          && clipPasteSeen(before: ClipFieldMark(location: 1, selected: 5), after: ClipFieldMark(location: 1, selected: 0))
          && clipPasteSeen(before: ClipFieldMark(characters: 3), after: ClipFieldMark(characters: 4)))
    check("clip paste: unchanged or unreadable is not seen", !clipPasteSeen(before: ClipFieldMark(location: 1), after: ClipFieldMark(location: 1))
          && !clipPasteSeen(before: ClipFieldMark(), after: ClipFieldMark(location: 1)))

    // The place, at both edges.
    let visible = NSRect(x: 0, y: 0, width: 1440, height: 875)
    let size = NSSize(width: 200, height: 32)
    let right = NSRect(x: 1424, y: 400, width: 16, height: 64)
    let left = NSRect(x: 0, y: 400, width: 16, height: 64)
    check("clip place: left of a line at the right edge, centred", clipFrame(size: size, edge: .right, line: right, visible: visible) == NSRect(x: 1220, y: 416, width: 200, height: 32))
    check("clip place: right of a line at the left edge", clipFrame(size: size, edge: .left, line: left, visible: visible) == NSRect(x: 20, y: 416, width: 200, height: 32))
    let second = NSRect(x: 1440, y: -200, width: 1000, height: 700)
    check("clip place: on the line's own screen", second.contains(clipFrame(size: size, edge: .left, line: NSRect(x: 1440, y: -200, width: 16, height: 64), visible: second)))
    let notice = NSRect(x: 1136, y: 384, width: 280, height: 80)
    check("clip place: under the notice bubble, above it at the bottom", clipFrame(size: size, edge: .right, line: right, visible: visible, avoid: notice).maxY == 376
          && clipFrame(size: size, edge: .right, line: NSRect(x: 1424, y: 8, width: 16, height: 64), visible: visible, avoid: NSRect(x: 1136, y: 8, width: 280, height: 80)).minY == 96)

    // The answer.
    func body(_ seq: Int, _ clip: [String: Any]? = nil, active: Bool = true, accessibility: Bool = false) -> Data {
        try! JSONSerialization.data(withJSONObject: ["seq": seq, "active": active, "clip": clip as Any? ?? NSNull(), "accessibility": accessibility] as [String: Any])
    }
    let entry: [String: Any] = ["id": "e1", "kind": "text", "preview": "hello", "device": "Pixel", "image": NSNull(), "age_ms": 20]
    check("clip answer: read", decodeClips(body(3, entry)) == ClipAnswer(seq: 3, active: true, clip: ClipArrival(id: "e1", kind: "text", preview: "hello", device: "Pixel", image: nil, age: 0.02)))
    check("clip answer: anything else is refused", decodeClips(Data("{}".utf8)) == nil && decodeClips(Data("nope".utf8)) == nil)

    // The controller, offscreen.
    var options = WidgetOptions()
    options.offscreen = true
    let window = WidgetController(api: WidgetAPI(base: "http://127.0.0.1:3999", token: "t"), parentPID: nil, options: options)
    let store = MemoryPlaceStore()
    window.placeStore = store
    window.openURL = { _ in }
    window.announce = { _ in }
    window.reduceMotion = { true }
    var clock = t0
    window.now = { clock }
    window.lineScreens = { [LineScreen(key: "uuid:A", frame: NSRect(x: 0, y: 0, width: 1440, height: 900), visible: visible)] }
    window.restoreLine()
    let paster = FakePaster()
    window.clips.paster = paster
    var sent: [(String, (Data?, Int) -> Void)] = []
    window.requestHook = { request, answer in
        sent.append(((request.httpMethod ?? "") + " " + (request.url?.path ?? "") + (request.url?.query.map { "?" + $0 } ?? ""), answer))
    }
    func answer(_ data: Data?, _ code: Int = 200) { if !sent.isEmpty { sent.removeFirst().1(data, code) } }
    func arrive(_ seq: Int, _ clip: [String: Any]) { answer(body(seq, clip)) }
    let clips = "GET /api/attention/widget/clips"

    window.pollClips()
    check("clip poll: nothing is asked before T-Agent says so", sent.isEmpty)
    window.setClipsActive(true)
    check("clip poll: the first one asks where to go on from", sent.map { $0.0 } == [clips])
    window.setClipsActive(true)
    check("clip poll: one at a time", sent.count == 1)
    answer(body(4))
    check("clip poll: then it is held", sent.map { $0.0 } == [clips + "?after=4&wait=10"] && window.clips.view == nil)
    arrive(5, entry)
    let pill = window.clips.view
    check("clip: the pill shows the entry, and the next request is out", pill?.label.stringValue == "hello" && sent.map { $0.0 } == [clips + "?after=5&wait=10"])
    check("clip: its label for VoiceOver", pill?.accessibilityLabel() == "Copied on Pixel: hello. Click to paste or copy.")
    check("clip: 32 high, at most 240 wide, beside the line", window.clips.panel.frame.height == 32 && window.clips.panel.frame.width <= 240
          && window.clips.panel.frame.maxX == window.testWidgetFrame.minX - 4 && window.clips.panel.frame.midY == window.testWidgetFrame.midY)
    check("clip: its window never takes the keyboard and is a panel that does not activate", !window.clips.panel.canBecomeKey
          && window.clips.panel.styleMask.contains(.nonactivatingPanel))
    for passes in [true, false] {
        window.applyPrefs(WindowPrefs(linePassThrough: passes))
        check("clip: takes clicks with pass through \(passes ? "on" : "off")", !window.clips.panel.ignoresMouseEvents && window.widget.ignoresMouseEvents == passes
              && window.clips.view === pill && pill?.hitTest(NSPoint(x: 20, y: 16)) === pill && pill?.hitTest(NSPoint(x: 20, y: 40)) == nil)
    }
    window.applyPrefs(WindowPrefs())
    window.testPlaceWidget(right: false)
    check("clip: follows the line to the other edge", window.clips.panel.frame.minX == window.testWidgetFrame.maxX + 4)
    window.testShowNotices([WidgetNotice(seq: 1, title: "Build finished")])
    check("clip: makes room for a notice", !window.clips.panel.frame.intersects(window.testBubbleFrame))
    window.testClearNotices()
    check("clip: and goes back", window.clips.panel.frame.midY == window.testWidgetFrame.midY)
    clock = clock.addingTimeInterval(4)
    pill?.onHover(true)
    check("clip: the pointer stops its time", window.clips.timer == nil && window.clips.clock.remaining(clock) == 2)
    pill?.onHover(false)
    check("clip: and leaving starts it again", window.clips.timer != nil)
    let longer = String(repeating: "long words ", count: 6)
    arrive(6, ["id": "e2", "kind": "text", "preview": longer, "device": "K01"])
    check("clip: a second entry replaces it with its whole time", window.clips.view !== pill && window.clips.view?.clip.id == "e2"
          && window.clips.clock.remaining(clock) == 6 && window.clips.panel.frame.width == 240)

    let wide = window.clips.panel.frame.width
    arrive(7, entry)
    check("clip: each has its own width, with the close mark inside", window.clips.panel.frame.width < wide && window.clips.view?.frame.width == window.clips.panel.frame.width
          && window.clips.view.map { $0.closeButton.frame.maxX < $0.bounds.width && $0.label.frame.maxX <= $0.closeButton.frame.minX } == true)
    arrive(8, ["id": "e2", "kind": "text", "preview": longer, "device": "K01"])

    // The click.
    func click() { window.clips.view?.onClick() }
    func copyAnswered(_ code: Int = 200) {
        guard let index = sent.firstIndex(where: { $0.0.hasPrefix("POST") }) else { return }
        sent.remove(at: index).1(Data("{\"ok\":true}".utf8), code)
    }
    var seq = 8
    func again() {
        seq += 1
        arrive(seq, entry)
    }
    click()
    click()
    check("clip click: the entry is written again, once", sent.filter { $0.0 == "POST /api/attention/widget/clips/e2/copy" }.count == 1 && paster.pastes == 0)
    copyAnswered()
    check("clip click: then pasted into the field", paster.pastes == 1 && window.clips.view?.outcome == .pasted && window.clips.view?.label.stringValue == "Pasted"
          && window.clips.clock.remaining(clock) == 1)
    again()
    paster.field = nil
    click()
    copyAnswered()
    check("clip click: no field: copied", paster.pastes == 1 && window.clips.view?.outcome == .copied)
    again()
    paster.field = FakePaster.Field()
    paster.seen = false
    click()
    copyAnswered()
    check("clip click: a paste that was refused: copied", paster.pastes == 2 && window.clips.view?.outcome == .copied)
    again()
    click()
    copyAnswered(503)
    check("clip click: a clipboard that was not written: nothing is typed", paster.pastes == 2 && window.clips.view?.outcome == .failed)
    again()
    click()
    window.clips.view?.onClose()
    copyAnswered()
    check("clip click: closed meanwhile: nothing is typed", paster.pastes == 2 && window.clips.view == nil)
    paster.trusted = false
    again()
    click()
    copyAnswered()
    check("clip permission: missing: copied, and one notice with a button", paster.pastes == 2 && window.clips.view?.outcome == .copied && paster.asked == 0
          && window.testBubbleTitle == "Paste into the focused field" && window.testBubbleView?.actionsView?.actions == [.allow])
    window.testBubbleView?.actionsView?.onAction(.allow)
    check("clip permission: the button asks the system", paster.asked == 1 && window.testBubbleTitle == nil)
    again()
    click()
    copyAnswered()
    check("clip permission: not explained again", window.testBubbleTitle == nil && store.values[clipExplainedKey] as? Bool == true)
    seq += 1
    answer(body(seq, accessibility: true))
    check("clip permission: the settings card's button asks too", paster.asked == 2)

    // How it goes, and when none comes.
    again()
    window.clips.view?.mouseDown(with: window.mouseEvent(.leftMouseDown, NSPoint(x: 40, y: 16)))
    window.clips.view?.mouseDragged(with: window.mouseEvent(.leftMouseDragged, NSPoint(x: 70, y: 18)))
    check("clip: a sideways drag takes it away", window.clips.view == nil)
    again()
    window.clips.view?.closeButton.performClick(nil)
    check("clip: so does its close mark", window.clips.view == nil)
    again()
    window.showDetail()
    check("clip: and the panel", window.clips.view == nil)
    again()
    check("clip: none beside the open panel", window.clips.view == nil)
    window.hideDetail()
    again()
    window.setClipsAway("locked", true)
    let late = sent
    sent = []
    check("clip: gone when the screen locks", window.clips.view == nil)
    late.first?.1(body(seq + 1, entry), 200)
    check("clip: what arrives while it is locked is not shown", window.clips.view == nil && sent.isEmpty)
    window.setClipsAway("locked", false)
    check("clip: nor later: it asks anew where to go on from", sent.map { $0.0 } == [clips])
    answer(body(seq + 1))
    seq += 1
    again()
    window.applyPrefs(WindowPrefs(clipBubble: false))
    check("clip: gone with its switch", window.clips.view == nil)
    answer(body(seq, active: false))
    check("clip poll: ends when it is off", sent.isEmpty && !window.clips.active)
    window.applyPrefs(WindowPrefs())
    window.setClipsActive(true)
    answer(nil, 500)
    check("clip poll: a failure waits for the next tick", sent.isEmpty && !window.clips.active)

    // The tick.
    check("clip tick: says whether it may paste, and reads whether to ask", window.api.tickRequest(after: nil, etag: nil, activity: true, paste: false).url?.query == "paste=0"
          && decodeTick(Data("{\"list\":null,\"clips\":{\"active\":true}}".utf8))?.clipsActive == true && decodeTick(Data("{\"list\":null}".utf8))?.clipsActive == false)
    check("clip prefs: on unless turned off", decodeWindowPrefs(Data("{}".utf8))?.clipBubble == true && decodeWindowPrefs(Data("{\"clip_bubble\":false}".utf8))?.clipBubble == false)
    check("clip: no window was put on screen", !window.testOnScreen)
}

/// --render-sample: the pill beside the line at both edges: a text, a picture, and the answers to a click.
func renderClipSamples(_ controller: WidgetController, dir: String, save: (String, Bool) -> Void) {
    let picture = NSImage(size: NSSize(width: 64, height: 48), flipped: false) { rect in
        NSGradient(starting: .systemTeal, ending: .systemOrange)?.draw(in: rect, angle: 45)
        return true
    }
    controller.clips.loadThumbnail = { _, done in done(picture) }
    let text = ClipArrival(id: "a", kind: "text", preview: "npm run test:quick -- test/shared-clipboard.test.js --jobs 2", device: "Pixel")
    let short = ClipArrival(id: "c", kind: "text", preview: "\u{4F60}\u{597D}, 10.8.8.10", device: "Pixel")
    let image = ClipArrival(id: "b", kind: "image", preview: "", device: "K01", image: "/sample")
    let cases: [(String, ClipArrival, ClipOutcome?)] = [("text", text, nil), ("short", short, nil), ("picture", image, nil), ("pasted", text, .pasted), ("copied", text, .copied)]
    for dark in [false, true] {
        controller.setAppearance(dark: dark)
        for right in [true, false] {
            controller.hideDetail()
            controller.loadForTest(sampleList())
            controller.testPlaceWidget(right: right)
            for (name, clip, outcome) in cases {
                controller.clipArrived(clip)
                if let outcome = outcome {
                    controller.clips.view?.show(outcome)
                    controller.positionClip()
                }
                let file = "clip-\(name)-\(right ? "right" : "left")-\(dark ? "dark" : "light").png"
                save(file, controller.renderBubbleScene((dir as NSString).appendingPathComponent(file), dark: dark, bubble: false))
            }
        }
    }
    controller.closeClip(animated: false)
}
