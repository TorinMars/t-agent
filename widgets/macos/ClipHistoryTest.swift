// T-Attention desktop widget: the --self-test checks and the pictures of the clipboard history panel. See main.swift for the overview and the build.
import AppKit

// MARK: - The sample history (the design's content)

private let sampleNow: Date = {
    var parts = DateComponents()
    parts.year = 2026
    parts.month = 12
    parts.day = 24
    parts.hour = 21
    parts.minute = 41
    return Calendar.current.date(from: parts) ?? Date()
}()

private func sampleEntry(_ id: Int, _ text: String, _ device: String, _ minutesAgo: Int, pin: String = "", picture: Bool = false) -> [String: Any] {
    ["id": "e\(id)", "kind": picture ? "image" : "text", "text": picture ? "" : text, "truncated": false, "tail": "", "snippet": "", "pin": pin,
     "pinned_at": pin.isEmpty ? 0 : id, "created_at": Double(Int(sampleNow.timeIntervalSince1970) - minutesAgo * 60) * 1000, "size": picture ? 340 * 1024 : text.utf8.count,
     "mime": picture ? "image/png" : "text/plain", "device": device, "source_kind": device == "Phone" ? "phone" : "engine",
     "image": picture ? "/nowhere/sample" as Any : NSNull()]
}

private let sampleLongText = "A longer paragraph: The panel opens with its top left corner at the pointer, moved as needed to stay inside the visible frame of the pointer's screen, and it never activates the app."
private let sampleChinese = "\u{4EFB}\u{52A1}\u{94FE}\u{63A5}\u{FF1A}\u{7535}\u{8111}\u{7AEF}\u{5728}\u{9875}\u{5934}\u{4E0B}\u{7684}\u{94FE}\u{63A5}\u{680F}"

private func samplePins() -> [[String: Any]] {
    [sampleEntry(1, "ssh deploy@staging.web-console.acme.dev", "TM1", 2000, pin: "b"),
     sampleEntry(2, "\u{5F20}\u{4F1F} 13800138000 \u{4E0A}\u{6D77}\u{5E02}\u{6D66}\u{4E1C}\u{65B0}\u{533A}\u{4E16}\u{7EAA}\u{5927}\u{9053}100\u{53F7}", "Phone", 4000, pin: "c")]
}

private func sampleHistory() -> [[String: Any]] {
    var out = [
        sampleEntry(101, "git rebase --onto main feat/task-links~3 feat/task-links", "TM1", 1),
        sampleEntry(102, "https://github.com/acme/web-console/pull/482", "K01", 9),
        sampleEntry(103, "", "Phone", 36, picture: true),
        sampleEntry(104, "  const height = Math.min(content, 640);\n  return height;", "TM1", 43),
        sampleEntry(105, sampleChinese, "Phone", 60),
        sampleEntry(106, "npm run test:quick -- test/task-links.test.js --jobs 2", "TM1", 71),
        sampleEntry(107, sampleLongText, "K01", 149),
        sampleEntry(108, "10.8.8.10", "TM1", 174),
        sampleEntry(109, "\u{2318}\u{21E7}C", "K01", 201),
        sampleEntry(110, "docs/design/shared-clipboard.md", "TM1", 226),
        sampleEntry(111, "SELECT id, url, name FROM task_links WHERE task_id = ? ORDER BY sort_order", "TM1", 250),
        sampleEntry(112, "Thanks, merged.", "K01", 337),
    ]
    let more = ["pm2 restart t-agent", "ssh k01", "v2.344.0", "git status --short", "Meeting moved to 15:30", "http://10.8.8.10:3000/",
                "node scripts/release.js patch", "widgets/macos/ClipPaste.swift", "#0a84ff", "adb -s emulator-5554 logcat",
                "\u{5468}\u{4E94}\u{4E0B}\u{5348}\u{53D1}\u{7248}\u{524D}\u{5148}\u{8DD1}\u{4E00}\u{904D}\u{6D4B}\u{8BD5}", "brew upgrade gh", "LGTM",
                "export NODE_ENV=production", "tail -f ~/.pm2/logs/t-agent-out.log", "attention_widget_settings_v1"]
    out += more.enumerated().map { index, text in
        sampleEntry(113 + index, text, index % 3 == 1 ? "K01" : (index % 5 == 4 ? "Phone" : "TM1"), 1200 + index * 7)
    }
    return out
}

private func samplePicture() -> NSImage {
    NSImage(size: NSSize(width: 320, height: 180), flipped: true) { _ in
        func color(_ hex: Int) -> NSColor {
            NSColor(srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        }
        color(0x2B4A6F).setFill()
        NSRect(x: 0, y: 0, width: 320, height: 180).fill()
        color(0xF5C86A).setFill()
        NSBezierPath(ovalIn: NSRect(x: 225, y: 25, width: 40, height: 40)).fill()
        func hill(_ points: [(CGFloat, CGFloat)], _ hex: Int) {
            let path = NSBezierPath()
            path.move(to: NSPoint(x: points[0].0, y: points[0].1))
            points.dropFirst().forEach { path.line(to: NSPoint(x: $0.0, y: $0.1)) }
            path.close()
            color(hex).setFill()
            path.fill()
        }
        hill([(0, 150), (85, 70), (145, 125), (190, 90), (320, 180), (0, 180)], 0x5F8F6B)
        hill([(0, 180), (120, 120), (210, 160), (320, 125), (320, 180)], 0x3D6650)
        return true
    }
}

/// Stands in for T-Agent: answers every request of the panel from the sample history, and records it.
private final class FakeHistory {
    var pins = samplePins()
    var history = sampleHistory()
    var current = "e101"
    var seq = 500
    var total = 128
    var enabled = true
    var reachable = true
    var copyStatus = 200
    var requests: [(method: String, path: String, query: String)] = []
    var held: [(Data?, Int) -> Void] = []  // GET /changes, answered by the test
    var deleted: [String: [String: Any]] = [:]

    var paths: [String] { requests.map { $0.method + " " + $0.path + ($0.query.isEmpty ? "" : "?" + $0.query) } }

    private func json(_ object: [String: Any], _ code: Int = 200) -> (Data, Int) {
        ((try? JSONSerialization.data(withJSONObject: object)) ?? Data(), code)
    }

    private func matches(_ row: [String: Any], _ query: String) -> Bool {
        (row["text"] as? String ?? "").range(of: query, options: .caseInsensitive) != nil
    }

    func answer(_ request: URLRequest, _ done: @escaping (Data?, Int) -> Void) {
        let url = request.url
        let path = (url?.path ?? "").replacingOccurrences(of: "/api/attention/widget/history", with: "")
        let query = url?.query ?? ""
        let method = request.httpMethod ?? ""
        requests.append((method, path, query))
        guard url?.path.contains("/history") == true else { return }
        guard reachable else { return done(nil, 0) }
        if path == "/changes" { return held.append(done) }
        let parts = path.split(separator: "/").map(String.init)
        let id = parts.count > 1 ? parts[1] : ""
        let reply: (Data, Int)
        switch (method, parts.first ?? "", parts.count > 2 ? parts[2] : "") {
        case ("GET", "", _):
            let q = URLComponents(url: url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value ?? ""
            let shownPins = q.isEmpty ? pins : pins.filter { matches($0, q) }
            let shown = q.isEmpty ? history : history.filter { matches($0, q) }
            reply = json(["enabled": enabled, "share": true, "state": "running", "seq": seq, "current": current, "pins": enabled ? shownPins : [],
                          "entries": enabled ? shown : [], "more": false, "total": enabled ? total : 0, "matched": shownPins.count + shown.count])
        case ("GET", "entries", _):
            let row = (pins + history).first { $0["id"] as? String == id }
            reply = json(["entry": row ?? [:], "chars": 1])
        case ("POST", "entries", "copy"):
            if copyStatus == 200 { current = id }
            reply = copyStatus == 200 ? json(["ok": true, "current": id]) : json(["error": "CLIPBOARD_NOT_WRITTEN", "message": "Not written"], copyStatus)
        case ("POST", "entries", "restore"):
            if let row = deleted.removeValue(forKey: id) {
                history.insert(row, at: 0)
                total += 1
            }
            reply = json(["entry": [:]])
        case ("PUT", "entries", "pin"):
            let pinned = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["pinned"] as? Bool ?? false
            if pinned, let index = history.firstIndex(where: { $0["id"] as? String == id }) {
                var row = history.remove(at: index)
                row["pin"] = "d"
                pins.append(row)
            } else if !pinned, let index = pins.firstIndex(where: { $0["id"] as? String == id }) {
                var row = pins.remove(at: index)
                row["pin"] = ""
                history.insert(row, at: 0)
            }
            reply = json(["entry": [:], "pins": []])
        case ("DELETE", "entries", _):
            if let index = history.firstIndex(where: { $0["id"] as? String == id }) {
                deleted[id] = history.remove(at: index)
                total -= 1
            }
            reply = json(["ok": true])
        case ("DELETE", "", _):
            total = pins.count
            history = []
            reply = json(["ok": true, "removed": 126])
        default:
            reply = json(["error": "NOT_FOUND", "message": "Not found"], 404)
        }
        done(reply.0, reply.1)
    }
}

/// The waits of the panel, run by hand.
private final class Waits {
    var list: [(TimeInterval, () -> Void)] = []
    func run(_ delay: TimeInterval) {
        let due = list.filter { $0.0 == delay }
        list.removeAll { $0.0 == delay }
        due.forEach { $0.1() }
    }
}

private final class FakePaster: ClipPaster {
    var trusted = true
    var pasted = 0
    var asked = 0
    func findField(_ done: @escaping (ClipField?) -> Void) { done(nil) }
    func paste(into field: ClipField, _ done: @escaping (Bool) -> Void) { done(false) }
    func askPermission() { asked += 1 }
    func postPaste() { pasted += 1 }
}

private func makeHistoryWindow(_ server: FakeHistory, _ waits: Waits) -> WidgetController {
    var options = WidgetOptions()
    options.persistPosition = false
    options.offscreen = true
    let window = WidgetController(api: WidgetAPI(base: "http://127.0.0.1:1", token: "t"), parentPID: nil, options: options)
    window.requestHook = { server.answer($0, $1) }
    window.openURL = { _ in }
    window.announce = { _ in }
    window.now = { sampleNow }
    let state = window.clipHistory
    state.appOn = true
    state.later = { waits.list.append(($0, $1)) }
    state.pointer = { NSPoint(x: 420, y: 800) }
    state.screenFrame = { _ in NSRect(x: 0, y: 0, width: 1440, height: 875) }
    state.modifiers = { [] }
    let picture = samplePicture()
    state.loadPicture = { _, _, done in done(picture, NSSize(width: 1280, height: 720)) }
    return window
}

private enum Key {
    static let escape: UInt16 = 53, down: UInt16 = 125, up: UInt16 = 126, ret: UInt16 = 36, delete: UInt16 = 51, tab: UInt16 = 48, one: UInt16 = 18
}

func clipHistorySelfTest(_ check: (String, Bool) -> Void) {
    stringTable = [:]
    // Rules: decoding and rows.
    let decoded = decodeClipRow(sampleEntry(1, "x", "TM1", 1, pin: "B"))
    check("history: a row is read, the pin in lower case", decoded?.pin == "b" && decoded?.device == "TM1" && decoded?.image == nil)
    check("history: an answer that is not a list is refused", decodeClipList(Data("{}".utf8)) == nil && decodeClipList(Data("x".utf8)) == nil)
    check("history: a picture never matches a search", !clipMatches(decodeClipRow(sampleEntry(2, "", "Phone", 1, picture: true))!, "p"))
    check("history: a search ignores case and finds Chinese", clipMatches(decodeClipRow(sampleEntry(3, "Hello World", "TM1", 1))!, "world")
          && clipMatches(decodeClipRow(sampleEntry(4, sampleChinese, "TM1", 1))!, "\u{94FE}\u{63A5}"))
    var long = decodeClipRow(sampleEntry(5, "a", "TM1", 1))!
    long.truncated = true
    long.tail = "the end"
    check("history: the server searches when the loaded rows do not say all", clipNeedsServerSearch(ClipListAnswer(enabled: true, share: true, seq: 1, current: nil, pins: [], entries: [long], more: false, total: 1))
          && clipNeedsServerSearch(ClipListAnswer(enabled: true, share: true, seq: 1, current: nil, pins: [], entries: [], more: true, total: 9))
          && !clipNeedsServerSearch(ClipListAnswer(enabled: true, share: true, seq: 1, current: nil, pins: [], entries: [decoded!], more: false, total: 1))
          && clipMatches(long, "end"))
    check("history: hints: the pin's letter, else the first nine of the history", clipHint(decoded!, historyIndex: nil) == "\u{2318}B"
          && clipHint(long, historyIndex: 0) == "\u{2318}1" && clipHint(long, historyIndex: 8) == "\u{2318}9" && clipHint(long, historyIndex: 9) == "")

    // The text of a row.
    let marks = clipGlyphs("  a\tb\nc ", query: "")
    check("history: the marks of spaces at the ends, a tab and a line break", marks.map { $0.text }.joined() == "\u{00B7}\u{00B7}a\u{21E5}b\u{23CE}c\u{00B7}"
          && marks.filter { $0.dim }.count == 5)
    check("history: a space in the middle is a space", clipGlyphs("a b", query: "")[1].text == " ")
    let bold = clipGlyphs("abcABC", query: "bc")
    check("history: every match is bold", bold.map { $0.bold } == [false, true, true, false, true, true])
    func cutTo(_ text: String, _ query: String, _ room: Int) -> String {
        clipCut(clipGlyphs(text, query: query)) { $0.count <= room }.map { $0.text }.joined()
    }
    let alphabet = "abcdefghijklmnopqrstuvwxyz"
    check("history: a text that fits is whole", cutTo("abc", "", 3) == "abc")
    check("history: else cut in the middle", cutTo(alphabet, "", 9) == "abcd\u{2026}wxyz")
    let hidden = clipCut(clipGlyphs(alphabet, query: "mno")) { $0.count <= 14 }
    check("history: a match in the middle stays in view", hidden.filter { $0.bold }.map { $0.text }.joined() == "mno" && hidden.count <= 14)
    var snip = decodeClipRow(sampleEntry(6, "start of a long text", "TM1", 1))!
    snip.snippet = "near the match here"
    check("history: a far match is shown from its snippet", clipRowGlyphs(snip, query: "match").map { $0.text }.joined() == "\u{2026}near the match here")
    var both = long
    both.text = "  begin"
    check("history: a long text is its start and end, marks only at the true ends",
          clipRowGlyphs(both, query: "").map { $0.text }.joined() == "\u{00B7}\u{00B7}beginthe end")

    // Times and sizes.
    let ms = sampleNow.timeIntervalSince1970 * 1000
    check("history: today, yesterday and a date", clipTime(ms - 60_000, now: sampleNow) == "today 21:40" && clipTime(ms - 86_400_000, now: sampleNow) == "yesterday 21:41"
          && clipTime(ms - 4 * 86_400_000, now: sampleNow) == "12/20 21:41")
    check("history: sizes", clipSizeText(12) == "12 B" && clipSizeText(340 * 1024) == "340 KB" && clipSizeText(3 * 1024 * 1024 / 2) == "1.5 MB")

    // Keys.
    func key(_ code: UInt16, _ text: String = "", _ flags: NSEvent.ModifierFlags = [], composing: Bool = false, undo: Bool = false) -> ClipKey {
        clipKeyAction(keyCode: code, characters: text, flags: flags, composing: composing, letters: ["b", "c"], canUndo: undo)
    }
    check("keys: arrows and Ctrl+N/J/P/K move", key(Key.down) == .next && key(Key.up) == .previous && key(45, "n", .control) == .next
          && key(38, "j", .control) == .next && key(35, "p", .control) == .previous && key(40, "k", .control) == .previous)
    check("keys: Command+arrows and Page keys go to the ends", key(Key.down, "", [.command, .function, .numericPad]) == .last && key(Key.up, "", .command) == .first
          && key(121) == .last && key(116) == .first)
    check("keys: Return copies, Option+Return pastes", key(Key.ret, "\r") == .choose(paste: false) && key(Key.ret, "\r", .option) == .choose(paste: true))
    check("keys: Command and Option with a number", key(Key.one, "1", .command) == .number(1, paste: false) && key(25, "9", .option) == .number(9, paste: true))
    check("keys: a pin's letter", key(11, "b", .command) == .letter("b", paste: false) && key(8, "c", .option) == .letter("c", paste: true))
    check("keys: Option+P pins, Option+Delete deletes, Option+Command+Delete clears", key(35, "p", .option) == .togglePin && key(Key.delete, "", .option) == .delete
          && key(Key.delete, "", [.command, .option]) == .clear && key(Key.delete) == .pass && key(Key.delete, "", .command) == .pass)
    check("keys: Ctrl+U, Command+Y, Command+comma, Escape", key(32, "u", .control) == .clearSearch && key(16, "y", .command) == .togglePreview
          && key(43, ",", .command) == .openPage && key(Key.escape, "\u{1B}") == .close)
    check("keys: the field keeps its editing keys", key(0, "a", .command) == .edit(.selectAll) && key(9, "v", .command) == .edit(.paste)
          && key(7, "x", .command) == .edit(.cut) && key(123) == .pass && key(124) == .pass && key(0, "a") == .pass && key(0, "A", .shift) == .pass)
    check("keys: Command+C copies the pin c, else the field's text", key(8, "c", .command) == .letter("c", paste: false)
          && clipKeyAction(keyCode: 8, characters: "c", flags: .command, composing: false, letters: [], canUndo: false) == .edit(.copy))
    check("keys: Command+Z restores a delete, else undoes typing", key(6, "z", .command, undo: true) == .undo && key(6, "z", .command) == .edit(.undo))
    check("keys: while an input method composes, nothing is taken", key(Key.ret, "\r", composing: true) == .pass && key(Key.escape, "", composing: true) == .pass
          && key(Key.down, "", composing: true) == .pass)
    check("keys: the question's keys", clipConfirmKey(keyCode: Key.escape) == .cancel && clipConfirmKey(keyCode: Key.ret) == .activate
          && clipConfirmKey(keyCode: Key.tab) == .switchFocus && clipConfirmKey(keyCode: 0) == .swallow)
    check("keys: no wrap at the ends", clipMove(0, 3, .previous) == 0 && clipMove(2, 3, .next) == 2 && clipMove(0, 3, .last) == 2 && clipMove(0, 0, .next) == 0)
    var hold = ClipHold(holding: true, moved: false)
    check("hold: a second press moves and wraps", hold.pressed(2, 3) == 0 && hold.moved)
    check("hold: letting go then copies", hold.released())
    var still = ClipHold(holding: true, moved: false)
    check("hold: without a second press nothing", !still.released() && !still.holding)
    check("hold: held while Shift or Command is down", clipModifiersHeld(.command) && clipModifiersHeld(.shift) && !clipModifiersHeld(.option))

    // Places.
    let visible = NSRect(x: 0, y: 0, width: 1440, height: 875)
    let size = NSSize(width: 450, height: 500)
    check("place: the top left corner at the pointer", clipPanelFrame(anchor: NSPoint(x: 300, y: 700), size: size, visible: visible) == NSRect(x: 300, y: 200, width: 450, height: 500))
    check("place: kept inside the visible frame", clipPanelFrame(anchor: NSPoint(x: 1400, y: 100), size: size, visible: visible) == NSRect(x: 986, y: 4, width: 450, height: 500)
          && clipPanelFrame(anchor: NSPoint(x: -50, y: 2000), size: size, visible: visible) == NSRect(x: 4, y: 371, width: 450, height: 500))
    check("place: at most 70% of the screen and 640", clipPanelMaxHeight(visible) == 612 && clipPanelMaxHeight(NSRect(x: 0, y: 0, width: 2000, height: 1400)) == 640)
    let preview = NSSize(width: 360, height: 200)
    check("place: the preview to the right, else to the left", clipPreviewFrame(panel: NSRect(x: 100, y: 200, width: 450, height: 500), size: preview, visible: visible)
          == NSRect(x: 554, y: 500, width: 360, height: 200)
          && clipPreviewFrame(panel: NSRect(x: 900, y: 200, width: 450, height: 500), size: preview, visible: visible).minX == 536)

    // The preference and the tick.
    check("prefs: clip_history", decodeWindowPrefs(Data("{\"clip_history\":false}".utf8))?.clipHistory == false && WindowPrefs().clipHistory)
    check("tick: the app's state", decodeTick(Data("{\"list\":null,\"clips\":{\"active\":false,\"app\":true}}".utf8))?.clipApp == true
          && decodeTick(Data("{\"list\":null,\"clips\":{\"active\":true}}".utf8))?.clipApp == false)

    clipHistoryFlowTest(check)
}

/// The panel on the controller, offscreen, against the stand-in for T-Agent.
private func clipHistoryFlowTest(_ check: (String, Bool) -> Void) {
    let server = FakeHistory()
    let waits = Waits()
    let window = makeHistoryWindow(server, waits)
    let state = window.clipHistory
    let paster = FakePaster()
    window.clips.paster = paster
    var opened: [URL] = []
    window.openURL = { opened.append($0) }
    func view() -> ClipPanelView { state.view! }
    func press(_ code: UInt16, _ text: String = "", _ flags: NSEvent.ModifierFlags = []) -> Bool { window.clipKey(keyCode: code, characters: text, flags: flags) }
    func rows() -> [ClipRow] { window.clipShownRows() }
    func highlighted() -> String { window.highlightedClip?.id ?? "" }

    window.syncClipShortcut()
    check("shortcut: wanted with the preference, the window's shortcuts and the app", window.clipShortcutWanted && !window.testHotKeysRegistered)
    window.applyPrefs(WindowPrefs(clipHistory: false))
    check("shortcut: not without its switch", !window.clipShortcutWanted)
    window.applyPrefs(WindowPrefs(hotkeys: false))
    check("shortcut: not with the window's shortcuts off", !window.clipShortcutWanted)
    window.applyPrefs(WindowPrefs())
    window.setClipHistoryApp(false)
    check("shortcut: not while the app is off", !window.clipShortcutWanted)
    window.setClipHistoryApp(true)

    window.clipShortcutPressed()
    check("open: the panel with the list, the first row highlighted", state.open && rows().count == 30 && state.highlight == 0 && view().list.rows.count == 30)
    check("open: at the pointer, as high as 70% of the screen", state.panel.frame == NSRect(x: 420, y: 800 - 612, width: 450, height: 612))
    check("open: nothing on screen offscreen", !state.panel.isVisible && !state.preview.isVisible)
    check("open: the footer and its count", view().footerText == clipFooterKeys(pinned: true) + "|128 entries")
    check("open: the pin's letter, the history's numbers, the check of the clipboard", view().list.rows[0].content.hint == "\u{2318}B"
          && view().list.rows[2].content.hint == "\u{2318}1" && view().list.rows[2].content.current && view().list.rows[2].content.separatorAbove
          && !view().list.rows[3].content.separatorAbove && view().list.rows[11].content.hint == "")
    check("open: a picture's row is taller", view().list.rows[4].frame.height == ClipPanelMetrics.pictureRow && view().list.rows[3].frame.height == ClipPanelMetrics.row)
    check("open: a row is read with its device and shortcut", view().list.rows[0].accessibilityLabel() == "ssh deploy@staging.web-console.acme.dev, copied on TM1, pinned as B"
          && view().list.rows[4].accessibilityLabel() == "Picture, copied on Phone, Shortcut Command 3")
    check("open: a long row is cut in the middle", view().list.rows[8].cutText().contains("\u{2026}") && view().list.rows[8].cutText().hasPrefix("A longer")
          && view().list.rows[8].cutText().hasSuffix("the app."))
    check("open: a watch for news is held", server.held.count == 1 && server.paths.last?.hasPrefix("GET /changes?after=500&current=e101") == true)

    _ = press(Key.down)
    check("keys: Down moves", state.highlight == 1 && view().list.rows[1].highlighted && !view().list.rows[0].highlighted)
    check("footer: Unpin on a pinned row, Pin on another", view().footerText.contains("Unpin"))
    _ = press(Key.down)
    check("footer: Pin on a history row", view().footerText.contains("\u{2325}P Pin "))
    _ = press(Key.down, "", .command)
    check("keys: Command+Down goes to the last row and scrolls to it", state.highlight == 29 && view().scroll.contentView.bounds.minY > 0)
    _ = press(Key.up, "", .command)
    check("keys: Command+Up to the first, at the top", state.highlight == 0 && view().scroll.contentView.bounds.minY == 0)

    // The preview.
    waits.run(ClipPanelMetrics.previewDelay)
    check("preview: 1.5 s after the highlight", state.previewShown && state.previewView?.shownText == "ssh deploy@staging.web-console.acme.dev"
          && state.previewView?.shownMeta.first == "Copied on: TM1")
    check("preview: beside the panel", state.preview.frame.minX == state.panel.frame.maxX + 4 && state.preview.frame.maxY == state.panel.frame.maxY)
    _ = press(16, "y", .command)
    check("preview: Command+Y hides it", !state.previewShown)
    _ = press(Key.down)
    check("preview: it does not come back at once", !state.previewShown)
    waits.run(ClipPanelMetrics.previewDelay)
    check("preview: but 1.5 s after the next move", state.previewShown)
    window.setClipHighlight(4, reveal: true)
    check("preview: a picture with its size", state.previewView?.showsPicture == true && state.previewView?.shownMeta.last == "Size: 1280 x 720, 340 KB")

    // Search.
    window.setClipQuery("task", field: true)
    check("search: the loaded rows filter at once, the first one highlighted", rows().map { $0.id } == ["e101", "e106", "e111"] && state.highlight == 0
          && view().footerText.hasSuffix("|128 entries"))
    check("search: the numbers are those of the shown history", view().list.rows.map { $0.content.hint } == ["\u{2318}1", "\u{2318}2", "\u{2318}3"])
    check("search: nothing more to ask", !waits.list.contains { $0.0 == ClipPanelMetrics.searchDelay })
    let threeRows: CGFloat = 32 + 1 + 72 + 8 + 25
    check("search: the panel is as high as its rows", state.panel.frame.height == threeRows && state.panel.frame.maxY == 800)
    window.setClipQuery("\u{94FE}\u{63A5}", field: true)
    check("search: Chinese filters", rows().map { $0.id } == ["e105"])
    window.setClipQuery("kubectl", field: true)
    check("search: no match says so", view().messageText == "No matches" && view().footerText == "|128 entries" && state.panel.frame.height < 130)
    _ = press(32, "u", .control)
    check("search: Ctrl+U empties it", state.query == "" && view().field.stringValue == "" && rows().count == 30)
    state.list!.more = true
    window.setClipQuery("ssh", field: true)
    check("search: with more history the server is asked after 200 ms", waits.list.contains { $0.0 == ClipPanelMetrics.searchDelay })
    let before = server.requests.count
    waits.run(ClipPanelMetrics.searchDelay)
    check("search: with its text", server.requests.count > before && server.requests[before].query.contains("q=ssh") && state.search?.query == "ssh")
    window.setClipQuery("", field: true)
    state.list!.more = false

    // Copy.
    _ = press(Key.down)
    _ = press(Key.down)
    check("copy: a row of the history", highlighted() == "e101")
    _ = press(Key.down)
    _ = press(Key.ret, "\r")
    check("copy: Return copies and closes", !state.open && server.current == "e102" && paster.pasted == 0 && state.view == nil)
    check("copy: the last list is kept for the next time", state.list != nil)
    window.clipShortcutPressed()
    check("copy: the check is on it", view().list.rows[3].content.current && !view().list.rows[2].content.current)
    _ = press(11, "b", .command)
    check("copy: a pin's letter copies and closes", !state.open && server.current == "e1")
    window.clipShortcutPressed()
    _ = press(Key.one, "1", .command)
    check("copy: Command+1 is the first of the history", !state.open && server.current == "e101")
    window.clipShortcutPressed()
    server.copyStatus = 503
    _ = press(Key.ret, "\r")
    check("copy: a refusal keeps the panel and says why", state.open && view().footerText == "Not written")
    waits.run(ClipPanelMetrics.errorMessage)
    check("copy: the message goes", view().footerText.hasPrefix("\u{23CE} Copy"))
    server.copyStatus = 200

    // Paste.
    paster.trusted = false
    _ = press(Key.ret, "\r", .option)
    check("paste: without the permission the entry is copied, the panel stays and says so", state.open && view().footerText == "Copied. Allow pasting in System Settings"
          && view().settingsShown && paster.pasted == 0 && server.current == "e1")
    view().onOpenSettings()
    check("paste: Open Settings asks for the permission", paster.asked == 1)
    paster.trusted = true
    _ = press(Key.ret, "\r", .option)
    check("paste: with it the panel closes first", !state.open && paster.pasted == 0)
    waits.run(ClipPanelMetrics.pasteDelay)
    check("paste: then Command+V", paster.pasted == 1)

    // Delete and undo.
    window.clipShortcutPressed()
    window.setClipHighlight(3, reveal: false)
    check("delete: the row to delete", highlighted() == "e102")
    _ = press(Key.delete, "", .option)
    check("delete: gone from the list, the count with it, and said", !rows().contains { $0.id == "e102" } && view().footerText == "Deleted   \u{2318}Z Undo"
          && server.total == 127 && state.list?.total == 127)
    _ = press(6, "z", .command)
    check("delete: Command+Z restores it", rows().contains { $0.id == "e102" } && highlighted() == "e102" && server.total == 128)
    _ = press(Key.delete, "", .option)
    waits.run(ClipPanelMetrics.deletedMessage)
    check("delete: the message goes after 5 s, the undo stays", view().footerText.hasPrefix("\u{23CE}") && state.undo.count == 1)

    // Pins.
    window.setClipHighlight(rows().firstIndex { $0.id == "e108" }!, reveal: true)
    _ = press(35, "p", .option)
    check("pin: it moves to the pinned group and stays highlighted", state.list?.pins.count == 3 && highlighted() == "e108" && state.highlight == 2)
    _ = press(35, "p", .option)
    check("pin: and back", state.list?.pins.count == 2 && highlighted() == "e108")

    // News while open.
    let asked = server.requests.count
    server.seq += 1
    server.held.removeLast()(Data("{\"seq\":\(server.seq),\"current\":null,\"enabled\":true}".utf8), 200)
    check("news: a new number reads the list again", server.paths.dropFirst(asked).contains { $0.hasPrefix("GET ?limit=") })

    // Clear.
    _ = press(Key.delete, "", [.command, .option])
    check("clear: asks inside the panel, Cancel first", state.confirm && view().confirm?.cancel.focused == true && state.panel.frame.height >= 180)
    _ = press(Key.down)
    check("clear: other keys do nothing meanwhile", state.confirm)
    _ = press(Key.ret, "\r")
    check("clear: Return on Cancel only closes the question", !state.confirm && !server.paths.contains("DELETE ?keep=pins"))
    _ = press(Key.delete, "", [.command, .option])
    _ = press(Key.tab)
    _ = press(Key.ret, "\r")
    check("clear: Tab to Clear, Return clears the unpinned", !state.confirm && server.paths.contains("DELETE ?keep=pins") && rows().count == 2 && state.undo.isEmpty)

    // Closing.
    _ = press(Key.escape, "\u{1B}")
    check("close: Escape closes and drops the search", !state.open && state.query == "")
    server.history = sampleHistory()
    server.total = 128
    state.list = nil

    // Hold and cycle.
    state.modifiers = { [.command, .shift] }
    window.clipShortcutPressed()
    check("hold: opened with the keys held", state.open && state.hold.holding)
    window.clipShortcutPressed()
    window.clipShortcutPressed()
    check("hold: each press moves one down", state.open && state.highlight == 2)
    window.clipModifiersChanged(.command)
    check("hold: Command still held: nothing yet", state.open)
    window.clipModifiersChanged([])
    check("hold: letting go copies the row and closes", !state.open && server.current == "e101")
    window.clipShortcutPressed()
    window.clipModifiersChanged([])
    check("hold: without a second press the panel stays", state.open)
    window.clipShortcutPressed()
    check("hold: then the shortcut closes it", !state.open)
    state.modifiers = { [] }

    // States.
    server.reachable = false
    state.list = nil
    window.clipShortcutPressed()
    check("state: unreachable, with a way to try again and no footer", view().messageText == "Could not reach T-Agent" && view().stateButtonTitle == "Try again"
          && view().footerText == "")
    server.reachable = true
    view().onRetry()
    check("state: trying again reads the list", rows().count == 30)
    _ = press(Key.escape)
    server.enabled = false
    window.clipShortcutPressed()
    check("state: the app off", view().messageText == "Shared clipboard is off" && view().stateButtonTitle == "Open its page" && view().footerText == "")
    view().onOpenPage()
    check("state: Open its page closes and opens it", !state.open && opened.last?.absoluteString == "http://127.0.0.1:1/?clipboard=1")
    server.enabled = true
    state.list = nil
    let held = server.history
    let pins = server.pins
    server.history = []
    server.pins = []
    server.total = 0
    window.clipShortcutPressed()
    check("state: nothing copied yet", view().messageText == "Nothing copied yet" && view().footerText == "|0 entries")
    _ = press(Key.escape)
    server.history = held
    server.pins = pins
    server.total = 128
    window.clipShortcutPressed()
    _ = press(43, ",", .command)
    check("keys: Command+comma opens the app's page", !state.open && opened.count == 2)
    window.clipShortcutPressed()
    window.setClipHistoryApp(false)
    check("off: the tick closes the panel when the app goes off", !state.open && state.list == nil)
    window.setClipHistoryApp(true)
    window.clipShortcutPressed()
    window.applyPrefs(WindowPrefs(clipHistory: false))
    check("off: and when the preference goes off", !state.open)
    window.applyPrefs(WindowPrefs())
    window.clipShortcutPressed()
    window.setClipsAway("locked", true)
    check("off: and when the screen locks", !state.open)
    window.setClipsAway("locked", false)
    check("history: no window was put on screen", !window.testOnScreen && !state.panel.isVisible && !state.preview.isVisible)
}

// MARK: - Pictures

/// --render-sample: the panel with the design's sample content, and the preview beside it, on a plain backdrop.
func renderClipHistorySamples(_ dir: String, _ save: (String, Bool) -> Void) {
    let saved = stringTable
    stringTable = [:]
    defer { stringTable = saved }
    func render(_ name: String, _ setUp: (WidgetController, FakeHistory, Waits, ClipHistoryState) -> Void) {
        let server = FakeHistory()
        let waits = Waits()
        let window = makeHistoryWindow(server, waits)
        let paster = FakePaster()
        window.clips.paster = paster
        let state = window.clipHistory
        setUp(window, server, waits, state)
        guard let view = state.view else { return save(name, false) }
        var parts: [(NSView, NSRect)] = [(view, state.panel.frame)]
        if state.previewShown, let preview = state.previewView { parts.append((preview, state.preview.frame)) }
        let all = parts.dropFirst().reduce(parts[0].1) { $0.union($1.1) }.insetBy(dx: -16, dy: -16)
        let canvas = NSView(frame: NSRect(origin: .zero, size: all.size))
        canvas.appearance = NSAppearance(named: .darkAqua)
        state.panel.contentView = nil
        state.preview.contentView = nil
        for (part, frame) in parts {
            part.frame = frame.offsetBy(dx: -all.minX, dy: -all.minY)
            canvas.addSubview(part)
        }
        let path = (dir as NSString).appendingPathComponent(name)
        save(name, renderView(canvas, to: path, background: NSColor(srgbRed: 0x3A / 255, green: 0x42 / 255, blue: 0x50 / 255, alpha: 1)))
    }
    func open(_ window: WidgetController) { window.openClipHistory() }
    func highlight(_ window: WidgetController, _ id: String) {
        window.setClipHighlight(window.clipShownRows().firstIndex { $0.id == id } ?? 0, reveal: true)
    }
    render("clip-open.png") { window, _, _, _ in open(window) }
    render("clip-search.png") { window, _, _, _ in
        open(window)
        window.setClipQuery("task", field: true)
    }
    render("clip-search-chinese.png") { window, _, _, _ in
        open(window)
        window.setClipQuery("\u{94FE}\u{63A5}", field: true)
    }
    render("clip-preview.png") { window, _, waits, _ in
        open(window)
        highlight(window, "e107")
        waits.run(ClipPanelMetrics.previewDelay)
    }
    render("clip-picture.png") { window, _, waits, _ in
        open(window)
        highlight(window, "e103")
        waits.run(ClipPanelMetrics.previewDelay)
    }
    render("clip-pins.png") { window, server, _, state in
        open(window)
        highlight(window, "e108")
        window.toggleClipPin()
        _ = (server, state)
    }
    render("clip-deleted.png") { window, _, _, _ in
        open(window)
        highlight(window, "e102")
        window.deleteHighlightedClip()
    }
    render("clip-clear.png") { window, _, _, _ in
        open(window)
        window.askClipClear()
    }
    render("clip-loading.png") { window, _, _, _ in
        window.requestHook = { _, _ in }
        open(window)
    }
    render("clip-empty.png") { window, server, _, _ in
        server.pins = []
        server.history = []
        server.total = 0
        open(window)
    }
    render("clip-nomatch.png") { window, _, _, _ in
        open(window)
        window.setClipQuery("kubectl", field: true)
    }
    render("clip-unreachable.png") { window, server, _, _ in
        server.reachable = false
        open(window)
    }
    render("clip-off.png") { window, server, _, _ in
        server.enabled = false
        open(window)
    }
    render("clip-paste-denied.png") { window, _, _, _ in
        (window.clips.paster as? FakePaster)?.trusted = false
        open(window)
        highlight(window, "e102")
        window.chooseClip(at: window.clipHistory.highlight, paste: true)
    }
}
