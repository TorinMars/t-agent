// T-Attention desktop widget: the --self-test checks of Part H (PartH-Calm.swift). See main.swift for the overview and the build.
import AppKit

/// Quiet notices, the ask bubble and rows, what each action sends, the Updates section and the line's fourth segment.
func runCalmSelfTest(_ check: (String, Bool) -> Void) {
    let base = "http://127.0.0.1:3999"

    // Reading.
    let asked = decodeAsk(sampleAsk("permission"))
    check("ask: kind, label, text, command and actions are read", asked?.kind == "permission" && asked?.label == "Permission"
          && asked?.command == true && asked?.detail.hasPrefix("node publish.js") == true
          && asked?.actions.map { $0.id } == ["open_session", "reply", "handled"] && asked?.actions.first?.primary == true
          && asked?.actions.last?.tone == "quiet")
    check("ask: none without a text or a known action", decodeAsk(nil) == nil && decodeAsk("x") == nil
          && decodeAsk(["text": "", "actions": [["id": "done", "label": "D"]]]) == nil
          && decodeAsk(["text": "t", "actions": [["id": "odd", "label": "D"]]]) == nil)
    check("ask: every action id of the contract has an action", ["done", "later", "confirm", "send_back", "open_session", "open_link", "reply",
          "handled", "security", "sessions"].allSatisfy { askRowActions[$0] != nil } && askRowActions.count == 10)
    check("ask: only the server's own sentences are translated", {
        stringTable = ["It is time.": "X", "Later": "Y"]
        defer { stringTable = [:] }
        return askText(ItemAsk(kind: "reminder", label: "", text: "It is time.", actions: [])) == "X"
            && askText(ItemAsk(kind: "question", label: "", text: "Later", actions: [])) == "Later"
    }())
    let plainNotice = decodeNotice(["seq": 1, "title": "T"])
    let quietNotice = decodeNotice(["seq": 2, "title": "T", "level": "update", "quiet": true, "seconds": 0])
    check("notice: level, quiet and ask; without them as before", plainNotice?.quiet == false && plainNotice?.level == ""
          && plainNotice?.ask == nil && quietNotice?.quiet == true && quietNotice?.level == "update"
          && decodeNotice(["title": "t", "quiet": 1])?.quiet == false)

    var options = WidgetOptions()
    options.persistPosition = false
    options.offscreen = true
    let window = WidgetController(api: WidgetAPI(base: base, token: "t"), parentPID: nil, options: options)
    var sent: [URLRequest] = []
    var waiting: [(Data?, Int) -> Void] = []
    var opened: [String] = []
    var menus: [NSMenu] = []
    var spoken: [String] = []
    window.requestHook = { request, answer in
        sent.append(request)
        waiting.append(answer)
    }
    window.openURL = { opened.append($0.absoluteString) }
    window.announce = { spoken.append($0) }
    window.hover.showMenu = { menu, _ in menus.append(menu) }
    var clock = Date(timeIntervalSince1970: 1_795_161_600)
    window.now = { clock }
    func describe(_ request: URLRequest) -> String {
        (request.httpMethod ?? "") + " " + (request.url?.path ?? "") + " " + (request.httpBody.flatMap { String(data: $0, encoding: .utf8) } ?? "")
    }
    func writes() -> [String] { sent.filter { $0.httpMethod != "GET" }.map(describe) }
    func answerAll(_ body: String = "{}", _ code: Int = 200) {
        while !waiting.isEmpty { waiting.removeFirst()(Data(body.utf8), code) }
    }
    func reset() {
        answerAll()
        sent = []
        menus = []
        window.testFinishActionsForRender()
        window.testClearNotices()
        window.testLetActionPausePass()
        clock = clock.addingTimeInterval(1)
    }

    // Quiet notices.
    window.testShowNotices([quietNotice!])
    check("quiet: no bubble, nothing spoken", window.testBubbleTitle == nil && spoken.isEmpty && window.testNoticesWaiting == 0)
    window.testStartTicking()
    sent = []
    window.testShowNotices([quietNotice!])
    check("quiet: the next tick comes at once", sent.map { $0.url?.path ?? "" } == ["/api/attention/widget/tick"] && window.testBubbleTitle == nil)
    waiting = []
    window.ticks.poll.inFlight = 0
    window.ticks.enabled = false
    let urgent = decodeNotice(["seq": 3, "title": "Now", "level": "urgent", "quiet": false])!
    window.testShowNotices([urgent])
    check("quiet: an urgent one shows the bubble as before", window.testBubbleTitle == "Now" && window.testBubbleView?.ask == nil)
    reset()
    window.testShowNotices([plainNotice!])
    check("quiet: a notice without the new keys shows the bubble as before", window.testBubbleTitle == "T" && window.testBubbleView?.ask == nil)
    reset()

    // The bubble of each kind.
    let expected: [String: [String]] = [
        "question": ["Open session", "Reply", "Handled"], "permission": ["Open session", "Reply", "Handled"],
        "review": ["Confirm", "Send back", "Open session"], "signin": ["It was me", "Not me"], "reminder": ["Mark as done", "Later"],
        "error": ["Open session", "Handled"], "restart": ["Show sessions", "Mark as done"],
    ]
    for kind in sampleAskKinds + ["restart"] {
        let sample = sampleAskCase(kind)
        window.loadForTest(sample.list)
        window.testShowNotices([sample.notice])
        let view = window.testBubbleView
        let buttons = window.testBubbleButtons as? [AskButton] ?? []
        check("bubble \(kind): its words and buttons", window.testBubbleActions == expected[kind]! && view?.kindField.stringValue
              == "\(sample.list.items[0].ask!.label) \u{00B7} TM1 \u{00B7} TAGENT" && view?.textField.stringValue == sample.list.items[0].ask!.text
              && view?.textField.maximumNumberOfLines == 4 && view?.textField.textColor == .labelColor)
        check("bubble \(kind): the primary action is the one default button", buttons.count == expected[kind]!.count
              && buttons.filter { $0.keyEquivalent == "\r" }.count == 1 && buttons.first?.keyEquivalent == "\r" && buttons.first?.filled == true
              && buttons.dropFirst().allSatisfy { !$0.filled && !$0.isBordered && $0.keyEquivalent == "" })
        check("bubble \(kind): buttons inside the bubble", view.map { view in
            view.layoutSubtreeIfNeeded()
            return buttons.allSatisfy { view.bounds.contains($0.convert($0.bounds, to: view)) }
        } == true && window.testBubbleFrame.width == bubbleWidth)
        reset()
    }
    let signin = sampleAskCase("signin")
    window.loadForTest(signin.list)
    window.testShowNotices([signin.notice])
    check("bubble: danger is red", (window.testBubbleButtons.last as? AskButton)?.textColor == .systemRed)
    reset()

    // What each action sends.
    let key = "/api/attention/widget/items/local:50"
    func press(_ kind: String, _ action: RowAction) -> [String] {
        let sample = sampleAskCase(kind)
        window.loadForTest(sample.list)
        window.testShowNotices([sample.notice])
        _ = window.testBubbleAction(action)
        return writes()
    }
    check("action handled", press("question", .handled) == ["POST \(key)/handled {}"] && window.testBubbleTitle == nil)
    reset()
    check("action confirm", press("review", .confirm) == ["POST \(key)/confirm {}"] && window.testBubbleTitle == nil)
    reset()
    check("action send_back is Reject", press("review", .reject) == ["POST \(key)/reject {}"] && window.testBubbleTitle == nil)
    reset()
    check("action done", press("signin", .done) == ["PATCH \(key) {\"status\":\"done\"}"] && window.testBubbleTitle == nil)
    reset()
    check("action open_session", press("question", .session)
          == ["POST /api/attention/widget/open-terminal {\"engine\":\"local\",\"task_id\":\"50\",\"terminal_id\":\"t1\"}"])
    reset()
    check("action security opens the item", press("signin", .security) == ["POST /api/attention/widget/open-item {\"key\":\"local:50\"}"]
          && window.testBubbleTitle == nil)
    reset()
    check("action sessions opens the item", press("restart", .sessions) == ["POST /api/attention/widget/open-item {\"key\":\"local:50\"}"])
    reset()
    check("action reply opens the field, Return is no longer the primary button's", press("question", .reply).isEmpty && window.testBubbleReplying
          && window.testBubbleButtons.allSatisfy { $0.keyEquivalent == "" })
    window.testBubbleType("Merge now")
    window.testBubbleKey(#selector(NSResponder.insertNewline(_:)))
    check("action reply sends the text", writes() == ["POST \(key)/reply {\"text\":\"Merge now\"}"])
    reset()

    var linked = sampleAskCase("question")
    linked.list.items[0].session = nil
    linked.list.items[0].link = "https://example.com/pr/7"
    linked.list.items[0].ask = ItemAsk(kind: "question", label: "Question", text: "Look", actions: [
        AskAction(id: "open_link", label: "Open link", primary: true), AskAction(id: "handled", label: "Handled")])
    window.loadForTest(linked.list)
    opened = []
    window.testShowNotices([linked.notice])
    _ = window.testBubbleAction(.link)
    check("action open_link", opened == ["https://example.com/pr/7"] && window.testBubbleTitle == nil && writes().isEmpty)
    reset()

    check("action later opens its menu, the bubble stays", press("reminder", .later).isEmpty && window.testBubbleTitle != nil
          && menus.last?.items.map { $0.title } == ["In 10 minutes", "In 1 hour", "Tomorrow at 09:00"])
    let choices = laterChoices(clock)
    var taipei = Calendar(identifier: .gregorian)
    taipei.timeZone = TimeZone(identifier: "Asia/Taipei")!
    check("later: the times", choices[0].1 == clock.addingTimeInterval(600) && choices[1].1 == clock.addingTimeInterval(3600)
          && taipei.dateComponents([.day, .hour, .minute], from: laterChoices(scheduleSampleNow, calendar: taipei)[2].1)
          == DateComponents(day: 21, hour: 9, minute: 0))
    menus.last?.performActionForItem(at: 1)
    let until = ISO8601DateFormatter().string(from: clock.addingTimeInterval(3600))
    check("later: the route, and the bubble closes", writes() == ["POST \(key)/later {\"until\":\"\(until)\"}"] && window.testBubbleTitle == nil)
    reset()

    // More than three actions.
    var many = sampleAskCase("question")
    many.list.items[0].ask!.actions.append(AskAction(id: "open_link", label: "Open link"))
    many.list.items[0].link = "https://example.com/more"
    window.loadForTest(many.list)
    window.testShowNotices([many.notice])
    let more = window.testBubbleView?.actionsView?.moreButton
    check("bubble: the fourth action is under More", window.testBubbleActions.count == 3 && more?.itemTitles == ["More", "Open link"])
    opened = []
    more?.menu?.performActionForItem(at: 1)
    check("bubble: and runs from there", opened == ["https://example.com/more"])
    reset()

    // The bubble follows the list.
    let question = sampleAskCase("question")
    var early = question.list
    early.items[0].ask = nil
    early.items[0].status = "working"
    window.loadForTest(early)
    window.testShowNotices([question.notice])
    check("bubble: a notice newer than the list shows its ask without buttons", window.testBubbleView?.ask?.kind == "question"
          && window.testBubbleActions.isEmpty)
    window.testApply(question.list)
    check("bubble: the next list brings the buttons", window.testBubbleActions == expected["question"]!)
    var changed = question.list
    changed.items[0].ask!.text = "Another question?"
    window.testApply(changed)
    check("bubble: a changed ask changes the words", window.testBubbleView?.textField.stringValue == "Another question?"
          && window.testBubbleActions == expected["question"]!)
    reset()

    // The rows.
    window.loadForTest(sampleAskList())
    func buttons(_ key: String) -> [AskButton] { window.testRowView(key)?.actionButtons as? [AskButton] ?? [] }
    check("rows: a Needs you row with an ask has text buttons", window.testButtonTitles("local:12") == ["Open session", "Reply", "Handled"]
          && window.testButtonTitles("local:9") == ["Confirm", "Send back", "Open session"])
    check("rows: one primary, in the accent colour; danger red, quiet secondary", buttons("local:12").map { $0.textColor }
          == [.controlAccentColor, .labelColor, .secondaryLabelColor] && buttons("local:14").map { $0.textColor } == [.controlAccentColor, .systemRed]
          && buttons("local:12").allSatisfy { !$0.isBordered && !$0.isIcon && $0.keyEquivalent == "" })
    check("rows: the buttons are inside the row and take their press", ["local:12", "local:9", "local:14", "remote:7:3"].allSatisfy {
        window.testButtonsInside($0)
    } && window.testButtonTakesPress("local:12", .session))
    check("rows: other rows keep their icons", window.testRowView("local:20")?.actionButtons.allSatisfy { $0.isIcon } == true)
    let spokenActions = window.testRowView("local:14")?.accessibilityCustomActions()?.map { $0.name } ?? []
    check("rows: VoiceOver keeps every action", spokenActions.contains("It was me") && spokenActions.contains("Not me")
          && spokenActions.contains("Open details") && spokenActions.contains("Open link: /h5?attention=14"))
    let menu = window.testMenuTitles("local:12")
    check("rows: the menu keeps every action", ["Details", "Open link", "Open session", "Reply", "Handled", "Edit", "Delete"]
          .allSatisfy { menu.contains($0) })
    check("rows: a row without an ask is as before", {
        window.loadForTest(sampleList())
        return window.testRowView("local:12")?.actionButtons.allSatisfy { $0.isIcon } == true
            && window.testButtonTitles("local:12") == ["Open link", "Open session", "Handled", "Reply"]
    }())
    window.loadForTest(sampleAskList())
    reset()
    _ = window.testPressButton("local:14", .done)
    check("rows: a press runs the action and the row is pending", writes() == ["PATCH /api/attention/widget/items/local:14 {\"status\":\"done\"}"]
          && window.testRowPending("local:14") && window.testSpinnerShown("local:14"))
    reset()
    window.loadForTest(sampleAskList())
    _ = window.testPressButton("local:14", .security)
    check("rows: Not me opens the item", writes() == ["POST /api/attention/widget/open-item {\"key\":\"local:14\"}"])
    reset()
    window.loadForTest(sampleAskList())
    _ = window.testPressButton("local:12", .handled)
    waiting.removeFirst()(Data("{}".utf8), 200)  // the action; the refresh after it stays out
    check("rows: after Handled the row leaves Needs you", window.testOrder.hasPrefix("needs[local:14 local:9 remote:7:3]"))
    reset()
    let scheduled = sampleScheduleList()
    var sendNow = scheduled
    let at = sendNow.items.firstIndex { $0.key == "remote:7:41" }!
    sendNow.items[at].ask = decodeAsk(sampleAsk("question", live: false))
    window.loadForTest(sendNow)
    check("rows: a prompt that was not sent keeps Send now, first and primary", window.testButtonTitles("remote:7:41").first == "Send now"
          && (window.testRowView("remote:7:41")?.actionButtons as? [AskButton])?.map { $0.style }.filter { $0 == .primary }.count == 1)
    reset()

    // The Updates section.
    window.loadForTest(sampleAskList())
    check("updates: without them there is no section and the line keeps three segments", window.calm.header == nil
          && window.testLooks.count == 3 && !window.testLines.contains("Updates"))
    window.setUpdates(sampleUpdates())
    check("updates: a section with the count and Mark all read, a fourth segment", window.testLines.contains("Updates")
          && window.calm.markAll?.isEnabled == true && window.calm.rows.count == 4 && window.testLooks.count == 4 && window.testLooks.last == .updates
          && window.testTooltip.hasSuffix("2 new updates"))
    window.setUpdates(sampleUpdates(unread: 1))
    check("updates: one unread is counted in the singular", window.testTooltip.hasSuffix("1 new update"))
    window.setUpdates(sampleUpdates())
    check("updates: one line each, a dot while unread", window.calm.rows.values.allSatisfy { $0.line.maximumNumberOfLines == 1 }
          && window.calm.rows[9]?.dot != nil && window.calm.rows[7]?.dot == nil && window.calm.rows[9]?.body == nil
          && window.calm.rows[9]?.toolTip?.contains("design index") == true)
    sent = []
    window.calm.rows[9]?.onToggle()
    check("updates: a click opens it and marks it read", writes() == ["POST /api/attention/widget/updates/read {\"ids\":[9]}"]
          && window.calm.rows[9]?.body != nil && window.calm.rows[9]?.bodyText?.string.contains("The design index is shorter.") == true
          && window.calm.rows[9]?.linkButton != nil && window.calm.updates?.unread == 1 && window.calm.rows[9]?.dot == nil)
    answerAll("{\"unread\":1}")
    opened = []
    window.calm.rows[9]?.linkButton?.performClick(nil)
    check("updates: Open link opens it", opened == ["https://github.com/example/t-agent/releases/tag/v2.356.1"])
    sent = []
    window.calm.rows[9]?.onToggle()
    check("updates: another click closes it, without a request", window.calm.rows[9]?.body == nil && writes().isEmpty)
    window.calm.markAll?.performClick(nil)
    check("updates: Mark all read", writes() == ["POST /api/attention/widget/updates/read {\"all\":true}"] && window.calm.updates?.unread == 0
          && window.calm.markAll == nil && window.testLooks == [.open, .needs, .off, .off])
    answerAll("{\"unread\":0}")
    window.setUpdates(sampleUpdates(offline: true))
    sent = []
    window.calm.rows[9]?.onToggle()
    check("updates: offline says so and writes nothing", window.calm.markAll?.isEnabled == false && writes().isEmpty
          && window.calm.rows[9]?.body != nil && window.calm.header?.subviews.contains { ($0 as? NSTextField)?.stringValue == "offline" } == true)
    window.setUpdates(sampleUpdates(empty: true))
    check("updates: none yet says so", window.testLines.contains("No updates yet.") && window.calm.markAll == nil && window.testLooks.count == 4)
    var long = sampleUpdates()
    long.items[0].text = (1...30).map { "Line \($0)" }.joined(separator: "\n")
    window.setUpdates(long)
    window.calm.rows[9]?.onToggle()
    answerAll("{\"unread\":1}")
    let opendHeight = window.calm.rows[9]?.body?.frame.height ?? 0
    window.detail.contentView?.layoutSubtreeIfNeeded()
    check("updates: at most eight lines, then it scrolls", window.calm.rows[9]?.body?.hasVerticalScroller == true && opendHeight < 8 * 16 + 1
          && window.testDetailFrame.height <= detailMaxHeight)
    window.setUpdates(nil)

    // The tick.
    window.testStartTicking()
    sent = []
    waiting = []
    func tick(_ updates: Any?) -> Data {
        var object: [String: Any] = ["etag": "e1", "list": NSNull(), "notices": ["seq": 0, "notices": []] as [String: Any]]
        if let updates = updates { object["updates"] = updates }
        return try! JSONSerialization.data(withJSONObject: object)
    }
    let body: [String: Any] = ["unread": 1, "items": [["id": 4, "at": "2026-12-25T01:00:00.000Z", "title": NSNull(), "text": "Hello",
                                                       "from": ["name": "A"], "link": NSNull(), "level": "update", "read": false]]]
    window.sendTick(wantList: false)
    waiting.removeFirst()(tick(body), 200)
    check("tick: updates are read", window.calm.updates == UpdatesList(unread: 1, items: [UpdateEntry(
          id: 4, at: activityTime("2026-12-25T01:00:00.000Z"), text: "Hello", sender: "A")]) && window.testLooks.count == 4)
    window.sendTick(wantList: false)
    waiting.removeFirst()(tick(nil), 200)
    check("tick: without updates (an older T-Agent) no section and three segments", window.calm.updates == nil && window.calm.header == nil
          && window.testLooks.count == 3)

    // The line.
    let box = NSRect(x: 0, y: 0, width: widgetWidth, height: widgetHeight)
    for edge in [LineEdge.left, .right] {
        let rects = lineSegmentRects(edge: edge, in: box, count: 4)
        check("line \(edge.rawValue): four segments of the same size and gap fit the window", rects.count == 4
              && rects.allSatisfy { $0.size == NSSize(width: 4, height: 12) && box.contains($0.insetBy(dx: -LineMetrics.outline, dy: -LineMetrics.outline)) }
              && rects[0].maxY - rects[3].minY == 54 && rects[0].minY - rects[1].maxY == 2)
    }
    check("line: the fourth is lit only while something is unread", lineSegments(LineCounts(open: 1, needs: 0, running: 0, updates: 3)).last == .updates
          && lineSegments(LineCounts(open: 1, needs: 0, running: 0, updates: 0)).last == .off)
    check("part H: no window was put on screen", !window.testOnScreen)
}
