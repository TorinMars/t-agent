// T-Attention desktop widget: the sample data and --render-sample. See main.swift for the overview and the build.
import AppKit

// MARK: - Sample data

func sampleList() -> ItemList {
    func item(_ key: String, _ status: String, _ title: String, order: Double, parent: String = "", custom: String = "",
              result: String = "", reason: String = "", pending: String = "", link: String = "", label: String = "",
              session: [String: Any]? = nil) -> WidgetItem {
        decodeItem(["key": key, "status": status, "title": title, "sort_order": order, "parent_key": parent,
                    "custom_status": custom, "result": result, "attention_reason": reason, "pending": ["kind": "question", "text": pending],
                    "notes": "", "link_url": link, "link_label": label, "session": session ?? NSNull()])!
    }
    func session(_ engine: String, _ task: String, live: Bool?) -> [String: Any] {
        ["engine": engine, "task_id": task, "terminal_id": "t1", "agent": "claude", "live": live.map { $0 as Any } ?? NSNull(),
         "open_path": "/?openTerminal=\(engine):\(task):t1"]
    }
    return ItemList(items: [
        item("local:12", "waiting_user", "Deploy the staging build", order: 50, pending: "Allow running npm publish?",
             link: "https://ci.example.com/run/12", label: "CI run", session: session("local", "12", live: true)),
        item("local:9", "review", "Refactor the login flow", order: 40, result: "Tests pass; ready to merge",
             link: "https://github.com/example/app/pull/42", label: "PR #42"),
        item("local:14", "review", "Check the new icons", order: 45, result: "Ready", link: "/h5?attention=14"),
        item("remote:7:3", "waiting_user", "Plan the database migration", order: 90, reason: "Pick a date for the cut-over",
             session: session("remote:7", "3", live: nil)),
        item("local:20", "working", "Build the widget API", order: 60, custom: "Blocked", session: session("local", "20", live: true)),
        item("local:21", "working", "Write the route tests", order: 59, parent: "local:20"),
        item("local:22", "working", "Fix the flaky stream test", order: 58, parent: "local:21", result: "Seen twice in CI"),
        item("local:23", "working", "Translate the strings", order: 57, link: "/files?path=strings.json"),
        item("remote:7:8", "working", "Index the server logs", order: 80, custom: "Step 3 of 5", link: "https://logs.example.com/run/8"),
        item("local:30", "todo", "Update the release notes", order: 10, link: "/docs/release-notes", label: "Draft"),
        item("remote:9:2", "todo", "Back up the studio disk", order: 20),
        item("local:1", "done", "Old task", order: 1), item("local:2", "failed", "Broken task", order: 2),
        item("remote:7:1", "cancelled", "Dropped task", order: 3),
    ], engines: [
        EngineInfo(key: "local", name: "MacBook", local: true, colorIndex: 0),
        EngineInfo(key: "remote:7", name: "K01", local: false, colorIndex: 3),
        EngineInfo(key: "remote:9", name: "Studio", local: false, colorIndex: 5),
    ], failed: ["K02"])
}

/// Part G: the list of the mockup with scheduled and recurring tasks, as an owner with schedules sends it (the clock of the
/// renders and the self-test is scheduleSampleNow in Asia/Taipei). Two engines: this machine (T01) and K01.
let scheduleSampleNow = Date(timeIntervalSince1970: 1_795_161_600)  // 2026-11-20T08:00:00Z, 16:00 in Taipei
func sampleScheduleList() -> ItemList {
    func item(_ key: String, _ status: String, _ title: String, order: Double, custom: String = "", reason: String = "", pending: String = "",
              session: [String: Any]? = nil, timing: [String: Any]? = nil) -> WidgetItem {
        var object: [String: Any] = ["key": key, "status": status, "title": title, "sort_order": order, "custom_status": custom,
                                     "attention_reason": reason, "pending": pending, "notes": "", "session": session ?? NSNull()]
        if let timing = timing { object.merge(timing) { _, new in new } }
        return decodeItem(object)!
    }
    func repeating(_ freq: String, _ time: String, days: [Int] = [], state: String, next: String?, fired: String? = nil, done: String? = nil,
                   then: [String: Any]? = nil, target: [String: Any]? = nil, exit: Int? = nil) -> [String: Any] {
        var rule: [String: Any] = ["freq": freq, "time": time]
        if !days.isEmpty { rule["days"] = days }
        var out: [String: Any] = ["schedule": ["kind": "repeat", "rule": rule, "tz": "Asia/Taipei"], "then_action": then ?? NSNull(),
                                  "schedule_state": state, "next_at": next ?? NSNull(), "runs": 4, "last_fired_at": fired ?? NSNull(),
                                  "last_done_at": done ?? NSNull(), "then_target": target ?? NSNull()]
        if let exit = exit { out["last_exit"] = exit }
        return out
    }
    let prompt: [String: Any] = ["kind": "prompt", "task_id": "12", "terminal_id": "t1", "text": "Run the nightly tests and report failures"]
    let promptTarget: [String: Any] = ["engine": "remote:7", "task_id": "12", "terminal_id": "t1", "name": "ONCALL-CC", "open_path": "/?openTerminal=remote:7:12:t1"]
    let script: [String: Any] = ["kind": "script", "task_id": "5", "script": "./scripts/backup.sh && git push", "timeout_min": 30]
    let scriptTarget: [String: Any] = ["engine": "local", "task_id": "5", "name": "Notes"]
    return ItemList(items: [
        item("local:40", "waiting_user", "Allow Bash", order: 90, pending: "Claude needs your permission",
             session: ["engine": "local", "task_id": "3", "terminal_id": "t2", "agent": "claude", "live": true, "open_path": "/?openTerminal=local:3:t2"]),
        item("remote:7:41", "waiting_user", "Nightly test run", order: 80, reason: "The session was busy at 02:00; the prompt was not sent",
             timing: repeating("daily", "02:00", state: "due", next: "2026-11-20T18:00:00.000Z", fired: "2026-11-19T18:00:00.000Z", then: prompt, target: promptTarget)),
        item("local:49", "waiting_user", "Sync the archive", order: 70, reason: "Script failed (exit 2) at 03:00",
             session: ["engine": "local", "task_id": "5", "terminal_id": "s-49-3", "agent": NSNull(), "live": false, "open_path": "/?openTerminal=local:5:s-49-3"],
             timing: repeating("daily", "03:00", state: "due", next: "2026-11-20T19:00:00.000Z", fired: "2026-11-19T19:00:00.000Z", then: script, target: scriptTarget)),
        item("local:42", "working", "Fix the login page", order: 60, custom: "In testing"),
        item("local:43", "todo", "Weekly review", order: 50,
             timing: repeating("weekly", "09:00", days: [1], state: "due", next: "2026-11-23T01:00:00.000Z", fired: "2026-11-16T01:00:00.000Z")),
        item("local:44", "todo", "Release 2.0", order: 40),
        item("local:45", "todo", "Renew the TLS certificate", order: 30,
             timing: ["schedule": ["kind": "once", "at": "2026-12-01T10:00", "tz": "Asia/Taipei"], "then_action": NSNull(), "schedule_state": "waiting",
                      "next_at": "2026-12-01T02:00:00.000Z", "runs": 0, "last_fired_at": NSNull(), "last_done_at": NSNull()]),
        item("local:46", "todo", "Daily standup notes", order: 20,
             timing: repeating("weekdays", "09:30", state: "waiting", next: "2026-11-21T01:30:00.000Z", fired: "2026-11-20T01:30:00.000Z", done: "2026-11-20T01:41:00.000Z")),
        item("remote:7:47", "todo", "Nightly build check", order: 10,
             timing: repeating("daily", "02:00", state: "waiting", next: "2026-11-20T18:00:00.000Z", fired: "2026-11-19T18:00:00.000Z", then: prompt, target: promptTarget)),
        item("local:48", "todo", "Back up notes", order: 5,
             timing: repeating("daily", "03:00", state: "waiting", next: "2026-11-20T19:00:00.000Z", fired: "2026-11-19T19:00:00.000Z", then: script, target: scriptTarget, exit: 0)),
        item("local:2", "done", "Old task", order: 1),
    ], engines: [
        EngineInfo(key: "local", name: "T01", local: true, colorIndex: 0, schedules: true),
        EngineInfo(key: "remote:7", name: "K01", local: false, colorIndex: 3, schedules: true),
    ], failed: [])
}

/// The notices of the bubble renders: (name, window in the right half, notices).
func sampleNotices() -> [(String, Bool, [WidgetNotice])] {
    func notice(_ seq: Int, _ object: [String: Any]) -> WidgetNotice {
        var full = object
        full["seq"] = seq
        return decodeNotice(full)!
    }
    let item = notice(12, ["kind": "item", "title": "Approve the deploy of the staging build", "status": "waiting_user",
                           "text": "Which environment should it go to?\nStaging is ready; production needs a window.",
                           "from": "T01 \u{00B7} SELF-TAGENT", "key": "local:12", "target": "http://127.0.0.1:3000/h5?attention=12"])
    let direct = notice(13, ["kind": "direct", "title": "Build finished", "text": "All 312 tests passed in 58 s.",
                             "from": "T03 \u{00B7} t-agent", "target": "http://127.0.0.1:3000/"])
    let many = (1...5).map { index in
        notice(20 + index, ["kind": "item", "title": "Review the change \(index)", "status": index == 5 ? "review" : "done",
                            "text": "Ready for your review.", "from": "T0\(index) \u{00B7} SELF-TAGENT", "key": "local:\(30 + index)"])
    }
    return [("item", true, [item]), ("direct", false, [direct]), ("more", true, many)]
}

/// --render-sample DIR: renders the widget and the panel in several states offscreen and exits.
func renderSample(_ dir: String) -> Never {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    var options = WidgetOptions()
    options.persistPosition = false
    options.offscreen = true
    let controller = WidgetController(api: WidgetAPI(base: nil, token: nil), parentPID: nil, options: options)
    controller.requestHook = { _, _ in }  // never the network
    controller.moveHook = { _, _, _ in }
    controller.openURL = { _ in }  // never the browser
    controller.announce = { _ in }  // never VoiceOver
    var written: [String] = []
    func save(_ name: String, _ ok: Bool) {
        let path = (dir as NSString).appendingPathComponent(name)
        print((ok ? "wrote " : "FAILED ") + path)
        if ok { written.append(path) }
    }
    for dark in [false, true] {
        let suffix = dark ? "dark" : "light"
        controller.setAppearance(dark: dark)
        controller.loadForTest(sampleList())
        save("widget-\(suffix).png", controller.renderWidget((dir as NSString).appendingPathComponent("widget-\(suffix).png"), dark: dark))
        save("panel-\(suffix).png", controller.renderPanel((dir as NSString).appendingPathComponent("panel-\(suffix).png"), dark: dark))
    }
    // The notice bubble beside the window: a task that needs you (window at the right, bubble on its left), a direct
    // message (window at the left, bubble on its right), and five notices at once (the newest with "+4 more").
    for (name, right, notices) in sampleNotices() {
        for dark in [false, true] {
            let file = "bubble-\(name)-\(dark ? "dark" : "light").png"
            controller.setAppearance(dark: dark)
            controller.loadForTest(sampleList())
            controller.testClearNotices()
            controller.testPlaceWidget(right: right)
            controller.testShowNotices(notices)
            save(file, controller.renderBubbleScene((dir as NSString).appendingPathComponent(file), dark: dark))
        }
    }
    renderPartBSamples(controller, dir: dir, save: save)
    controller.testClearNotices()
    renderPartDSamples(controller, dir, save)  // Part D
    let dark = false
    controller.setAppearance(dark: dark)
    controller.loadForTest(sampleList())
    controller.testDragBegin("local:30", over: DebugDrag(source: "local:30", over: "@working", lowerHalf: false, onHeader: true))
    save("drag-to-working.png", controller.renderPanel((dir as NSString).appendingPathComponent("drag-to-working.png"), dark: dark))
    controller.testDragCancel()
    controller.loadForTest(sampleList())
    controller.testDragBegin("local:23", over: DebugDrag(source: "local:23", over: "local:20", lowerHalf: false))
    save("drag-reorder.png", controller.renderPanel((dir as NSString).appendingPathComponent("drag-reorder.png"), dark: dark))
    controller.testDragCancel()
    controller.loadForTest(sampleList())
    _ = controller.sendMouseDrag(DebugDrag(source: "local:23", over: "remote:7:8", lowerHalf: false))
    save("drag-refused.png", controller.renderPanel((dir as NSString).appendingPathComponent("drag-refused.png"), dark: dark))
    controller.loadForTest(sampleList())
    if let form = controller.testOpenCreate() {
        form.nameField.stringValue = "Review the widget"
        form.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
        save("form-create.png", controller.renderPanel((dir as NSString).appendingPathComponent("form-create.png"), dark: dark))
        controller.testClose()
    }
    if controller.testOpenFromRowMenu("local:20", L("Edit")) != nil {
        save("form-edit.png", controller.renderPanel((dir as NSString).appendingPathComponent("form-edit.png"), dark: dark))
        controller.testClose()
    }
    if controller.testOpenFromRowMenu("local:23", L("Delete")) != nil {
        save("delete-confirm.png", controller.renderPanel((dir as NSString).appendingPathComponent("delete-confirm.png"), dark: dark))
        controller.testClose()
    }
    // A Confirm that is out: the row dimmed with its spinner (the request is never answered here).
    controller.loadForTest(sampleList())
    _ = controller.testPressButton("local:9", .confirm)
    save("action-pending.png", controller.renderPanel((dir as NSString).appendingPathComponent("action-pending.png"), dark: dark))
    controller.testFinishActionsForRender()
    controller.loadForTest(nil)
    save("unreachable-panel.png", controller.renderPanel((dir as NSString).appendingPathComponent("unreachable-panel.png"), dark: dark))
    save("unreachable-widget.png", controller.renderWidget((dir as NSString).appendingPathComponent("unreachable-widget.png"), dark: dark))
    renderLineSamples(controller, dir: dir, save: save)
    renderClipSamples(controller, dir: dir, save: save)
    renderClipHistorySamples(dir, save)
    renderActivitySample(controller, dir: dir, save: save)  // Part C
    renderLookSamples(controller, dir: dir, save: save)  // Part F
    renderScheduleSamples(controller, dir: dir, save: save)  // Part G
    renderCalmSamples(controller, dir: dir, save: save)  // Part H
    exit(controller.testOnScreen || written.isEmpty ? 1 : 0)
}

/// The count combinations whose lines differ: every mix of zero and not zero, and no list.
let sampleLineCounts: [(String, LineCounts)] = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), (1, 1, 0), (1, 0, 1), (0, 1, 1), (1, 1, 1)]
    .map { ("\($0.0)\($0.1)\($0.2)", LineCounts(open: $0.0, needs: $0.1, running: $0.2)) }
    + [("no list", LineCounts(open: nil, needs: nil, running: 0))]
    + [("1110 updates", LineCounts(open: 1, needs: 1, running: 1, updates: 0)), ("1111 updates", LineCounts(open: 1, needs: 1, running: 1, updates: 2))]

/// Every look of the line on a white window and on a dark terminal, at the left and the right edge: the real size (2x)
/// beside the same drawing four times larger. `zoom` 1 leaves out the large one.
func renderLineSheet(_ path: String, dark: Bool, zoom: CGFloat) -> Bool {
    let box = NSSize(width: LineMetrics.boxWidth, height: LineMetrics.boxHeight)
    let scale: CGFloat = 2, gap: CGFloat = 12, patch: CGFloat = 40, label: CGFloat = 14
    let small = patch, large = zoom > 1 ? patch * zoom : 0
    let cell = NSSize(width: small + large + gap * 2, height: max(box.height * max(zoom, 1), box.height) + label)
    let columns = 5
    let edges: [LineEdge] = [.left, .right]
    let rows = (sampleLineCounts.count + columns - 1) / columns
    let size = NSSize(width: cell.width * CGFloat(columns) + gap, height: (cell.height + gap) * CGFloat(rows * edges.count) + gap)
    guard let out = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                     colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
          let context = NSGraphicsContext(bitmapImageRep: out) else { return false }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    let base = NSAffineTransform()
    base.scale(by: scale)
    base.concat()
    NSColor(white: 0.5, alpha: 1).setFill()
    NSRect(origin: .zero, size: size).fill()
    let ground = dark ? NSColor(srgbRed: 0.07, green: 0.08, blue: 0.09, alpha: 1) : NSColor.white
    let ink = dark ? NSColor(white: 0.75, alpha: 1) : NSColor(white: 0.15, alpha: 1)
    /// A piece of a window at the screen's edge with its text, and the line over it, `factor` times larger.
    func draw(_ counts: LineCounts, _ edge: LineEdge, at origin: NSPoint, width: CGFloat, factor: CGFloat) {
        NSGraphicsContext.saveGraphicsState()
        let move = NSAffineTransform()
        move.translateX(by: origin.x, yBy: origin.y)
        move.scale(by: factor)
        move.concat()
        let area = NSRect(x: 0, y: 0, width: width / factor, height: box.height)
        NSBezierPath(rect: area).addClip()
        ground.setFill()
        area.fill()
        for line in 0..<6 {
            NSAttributedString(string: "$ npm run test:quick ok 312", attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 7, weight: .regular), .foregroundColor: ink,
            ]).draw(at: NSPoint(x: edge == .left ? 0 : -60, y: 3 + CGFloat(line) * 10))
        }
        let frame = NSRect(x: edge == .left ? 0 : area.width - box.width, y: 0, width: box.width, height: box.height)
        let paint = { drawLineSegments(lineSegments(counts), edge: edge, in: frame) }
        if #available(macOS 11.0, *), let appearance = NSAppearance(named: dark ? .darkAqua : .aqua) {
            appearance.performAsCurrentDrawingAppearance(paint)
        } else {
            paint()
        }
        NSGraphicsContext.restoreGraphicsState()
    }
    var row = 0
    for edge in edges {
        for start in stride(from: 0, to: sampleLineCounts.count, by: columns) {
            let y = size.height - CGFloat(row + 1) * (cell.height + gap)
            for (column, entry) in sampleLineCounts[start..<min(start + columns, sampleLineCounts.count)].enumerated() {
                let x = gap + CGFloat(column) * cell.width
                draw(entry.1, edge, at: NSPoint(x: x, y: y + (cell.height - label - box.height) / 2), width: small, factor: 1)
                if zoom > 1 { draw(entry.1, edge, at: NSPoint(x: x + small + gap, y: y), width: large, factor: zoom) }
                NSAttributedString(string: "\(entry.0) \(edge.rawValue)", attributes: [
                    .font: NSFont.systemFont(ofSize: 9), .foregroundColor: NSColor.white,
                ]).draw(at: NSPoint(x: x, y: y + cell.height - label + 2))
            }
            row += 1
        }
    }
    NSGraphicsContext.restoreGraphicsState()
    guard let png = out.representation(using: .png, properties: [:]) else { return false }
    return (try? png.write(to: URL(fileURLWithPath: path))) != nil
}

/// --render-sample: line-sheet-*.png (every look, enlarged 4x beside the real size), line-real-*.png (the real size
/// alone), and the line with the panel open and with a notice bubble, at both edges.
func renderLineSamples(_ controller: WidgetController, dir: String, save: (String, Bool) -> Void) {
    func path(_ name: String) -> String { (dir as NSString).appendingPathComponent(name) }
    for dark in [false, true] {
        let suffix = dark ? "dark" : "light"
        save("line-sheet-\(suffix).png", renderLineSheet(path("line-sheet-\(suffix).png"), dark: dark, zoom: 4))
        save("line-real-\(suffix).png", renderLineSheet(path("line-real-\(suffix).png"), dark: dark, zoom: 1))
        controller.setAppearance(dark: dark)
        for right in [true, false] {
            let edge = right ? "right" : "left"
            controller.testClearNotices()
            controller.loadForTest(sampleList())
            controller.testPlaceWidget(right: right)
            controller.positionDetail()
            let panel = "line-panel-\(edge)-\(suffix).png"
            save(panel, controller.renderBubbleScene(path(panel), dark: dark, panel: true, bubble: false))
            controller.testShowNotices(sampleNotices()[0].2)
            let bubble = "line-bubble-\(edge)-\(suffix).png"
            save(bubble, controller.renderBubbleScene(path(bubble), dark: dark))
        }
    }
    controller.testClearNotices()
}

// MARK: - Part H: asks and updates

/// The `ask` of one kind as the server writes it (lib/attention-ask.mjs); `live`: its terminal takes a reply.
func sampleAsk(_ kind: String, live: Bool = true) -> [String: Any] {
    func action(_ id: String, _ label: String, _ extra: [String: Any] = [:]) -> [String: Any] {
        ["id": id, "label": label].merging(extra) { _, new in new }
    }
    func ask(_ label: String, _ text: String, _ actions: [[String: Any]], detail: String? = nil, command: Bool = false) -> [String: Any] {
        ["kind": kind, "label": label, "text": text, "detail": detail ?? NSNull(),
         "detail_kind": detail == nil ? NSNull() : (command ? "command" : "text") as Any, "actions": actions]
    }
    let primary: [String: Any] = ["primary": true], quiet: [String: Any] = ["tone": "quiet"]
    let answer = [action("open_session", "Open session", primary)] + (live ? [action("reply", "Reply")] : []) + [action("handled", "Handled", quiet)]
    switch kind {
    case "question":
        return ask("Question", "Both branches are tested. Merge feat/chat-box and feat/panel-drop now, or wait for the flaky test fix?", answer)
    case "permission":
        return ask("Permission", "Claude wants to run a command", answer,
                   detail: "node publish.js --platform douyin,xiaohongshu --video out/2026-12-26-agent-video-part-1.mp4", command: true)
    case "review":
        return ask("Check and confirm", "Finished. Check it and confirm.",
                   [action("confirm", "Confirm", primary), action("send_back", "Send back"), action("open_session", "Open session", quiet)],
                   detail: "All 932 checks pass; the branch is ready to merge")
    case "signin":
        return ask("Sign-in check", "Was it you? If not, sign that device out.",
                   [action("done", "It was me", primary), action("security", "Not me", ["tone": "danger"])])
    case "reminder":
        return ask("Reminder", "Send the weekly report", [action("done", "Mark as done", primary), action("later", "Later")])
    case "error":
        return ask("Stopped with an error", "API Error: 529 overloaded_error. The session stopped in the middle of the test run.",
                   [action("open_session", "Open session", primary), action("handled", "Handled", quiet)])
    case "restart":
        return ask("Interrupted sessions", "A restart interrupted sessions.",
                   [action("sessions", "Show sessions", primary), action("done", "Mark as done", quiet)])
    default:
        return [:]
    }
}

let sampleAskKinds = ["question", "permission", "review", "signin", "reminder", "error"]

/// The sample list with an ask on each task of Needs you, and a reminder that is due.
func sampleAskList() -> ItemList {
    var list = sampleList()
    let kinds = ["local:12": "permission", "local:9": "review", "local:14": "signin", "remote:7:3": "question"]
    for index in list.items.indices {
        if let kind = kinds[list.items[index].key] { list.items[index].ask = decodeAsk(sampleAsk(kind, live: list.items[index].session?.live == true)) }
    }
    return list
}

/// One task that waits, of this ask kind, and the notice about it.
func sampleAskCase(_ kind: String) -> (list: ItemList, notice: WidgetNotice) {
    let titles = ["question": "Merge steps 2 and 3, test and release", "permission": "Make and publish the three AI agent videos",
                  "review": "Refactor the login flow", "signin": "New sign-in from a phone", "reminder": "Weekly report",
                  "error": "Run the nightly test suite", "restart": "Restart left sessions waiting"]
    let status = kind == "review" ? "review" : kind == "reminder" ? "todo" : "waiting_user"
    var object: [String: Any] = [
        "key": "local:50", "status": status, "title": titles[kind] ?? kind, "sort_order": 1, "ask": sampleAsk(kind),
        "session": ["engine": "local", "task_id": "50", "terminal_id": "t1", "agent": "claude", "live": true,
                    "open_path": "/?openTerminal=local:50:t1"],
    ]
    if kind == "reminder" { object["schedule_state"] = "due" }
    let item = decodeItem(object)!
    let notice = decodeNotice(["seq": 60, "kind": "item", "title": item.title, "status": status, "key": "local:50",
                               "from": "TM1 \u{00B7} TAGENT", "level": "ask", "ask": sampleAsk(kind)])!
    return (ItemList(items: [item], engines: [EngineInfo(key: "local", name: "MacBook", local: true, colorIndex: 0)], failed: []), notice)
}

func sampleUpdates(unread: Int = 2, offline: Bool = false, empty: Bool = false, now: Date = Date()) -> UpdatesList {
    func entry(_ id: Int, _ ago: TimeInterval, _ title: String, _ text: String, _ sender: String, read: Bool, link: String = "") -> UpdateEntry {
        UpdateEntry(id: id, at: now.addingTimeInterval(-ago), title: title, text: text, sender: sender, link: link, read: read)
    }
    let items = empty ? [] : [
        entry(9, 60, "T-Agent v2.356.1 released", "Fix: stopping Remote ADB on Android no longer closes the app.\nThe design index is shorter.",
              "TAGENT-1224", read: unread < 1, link: "https://github.com/example/t-agent/releases/tag/v2.356.1"),
        entry(8, 1800, "T-Agent v2.356.0 released", "T-Agent Browser moved to its own repository.", "TAGENT-1224", read: unread < 2),
        entry(7, 30000, "", "Enter sends at once, a long press makes a new line; the translate button moved.", "TBROWSER", read: true),
        entry(6, 200000, "Videos published", "All three videos are published.", "\u{89C6}\u{9891}\u{5236}\u{4F5C}", read: true),
    ]
    return UpdatesList(unread: empty ? 0 : unread, items: items, offline: offline)
}

/// --render-sample, Part H: the ask bubble of every kind, the panel's rows with asks and the Updates section, the line.
func renderCalmSamples(_ controller: WidgetController, dir: String, save: (String, Bool) -> Void) {
    func path(_ name: String) -> String { (dir as NSString).appendingPathComponent(name) }
    for dark in [false, true] {
        let suffix = dark ? "dark" : "light"
        controller.setAppearance(dark: dark)
        for kind in sampleAskKinds + ["restart"] {
            let sample = sampleAskCase(kind)
            controller.testClearNotices()
            controller.loadForTest(sample.list)
            controller.testPlaceWidget(right: true)
            controller.testShowNotices([sample.notice])
            let name = "bubble-ask-\(kind)-\(suffix).png"
            save(name, controller.renderBubbleScene(path(name), dark: dark))
        }
        controller.testClearNotices()
        controller.setUpdates(nil)
        controller.loadForTest(sampleAskList())
        let asks = "panel-asks-\(suffix).png"
        save(asks, controller.renderPanel(path(asks), dark: dark))
        controller.scrollList(to: 150)
        let more = "panel-asks-scrolled-\(suffix).png"
        save(more, controller.renderPanel(path(more), dark: dark))
        var quietList = sampleAskList()
        quietList.items = quietList.items.filter { $0.key == "local:9" || $0.key == "local:30" }
        quietList.failed = []
        let at = controller.now()  // earlier renders set a fixed clock
        for (state, updates) in [("unread", sampleUpdates(now: at)), ("opened", sampleUpdates(now: at)), ("empty", sampleUpdates(empty: true, now: at)),
                                 ("offline", sampleUpdates(offline: true, now: at))] {
            controller.setUpdates(nil)
            controller.loadForTest(quietList)
            controller.setUpdates(updates)
            if state == "opened" { controller.toggleUpdate(9) }
            controller.positionDetail()
            controller.detail.contentView?.layoutSubtreeIfNeeded()
            controller.scrollList(to: max(controller.documentView.frame.height - controller.scrollView.frame.height, 0))
            let name = "panel-updates-\(state)-\(suffix).png"
            save(name, controller.renderPanel(path(name), dark: dark))
        }
        for (state, unread) in [("on", 2), ("off", 0)] {
            controller.loadForTest(sampleAskList())
            controller.setUpdates(sampleUpdates(unread: unread, now: at))
            controller.testPlaceWidget(right: true)
            let name = "line-updates-\(state)-\(suffix).png"
            save(name, controller.renderBubbleScene(path(name), dark: dark, bubble: false))
        }
        controller.setUpdates(nil)
    }
}
