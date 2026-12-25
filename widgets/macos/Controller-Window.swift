// T-Attention desktop widget: the controller, the collapsed window and the detail panel. See main.swift for the overview and the build.
import AppKit

extension WidgetController {
    // MARK: Collapsed window

    /// The window is the line's pointer target: clear, without a shadow or a background (Line.swift).
    func buildWidget() {
        let root = DragView(frame: NSRect(origin: .zero, size: widgetSize))
        // Only while the window takes the mouse; else the monitors of LinePointer.swift are the hover.
        root.onEnter = { [weak self] in if self?.linePassesThrough == false { self?.pointerEntered() } }
        root.onExit = { [weak self] in if self?.linePassesThrough == false { self?.pointerExited() } }
        root.onPressAction = { [weak self] in self?.openPanelFromAccessibility() }
        root.onShowMenu = { [weak self, weak root] in
            if let self = self, let root = root { self.hover.showMenu(self.makeMenu([]), root) }
        }
        root.onDragBegin = { [weak self] in self?.dragBegan() }
        root.onDragMove = { [weak self] in self?.positionBubble() }  // the bubble follows the window
        root.onDragEnd = { [weak self] in self?.dragEnded() }
        root.menu = makeMenu([])
        root.setAccessibilityElement(true)
        root.setAccessibilityRole(.group)
        widgetRoot = root
        root.addSubview(lineView)
        widget.hasShadow = false
        applyLinePassThrough()  // else the clear part of the box takes the pointer too
        widget.contentView = root
        updateCollapsed()
    }

    /// The line's three segments, and its tooltip and VoiceOver label, from the list and the live activity.
    func updateCollapsed() {
        let counts = lineCounts()
        lineView.show(counts)
        let text = summary == nil ? (problem ?? L("Tasks")) : lineSpeech(counts)
        widgetRoot?.toolTip = text
        widgetRoot?.setAccessibilityLabel(text)
        updateTitleControls()
    }

    /// Open tasks, Needs you merged with the waiting terminals (needsYouCount), and the running terminals (0 while
    /// "Show what agents are doing" is off). The first two are nil while there is no list.
    func lineCounts() -> LineCounts {
        let terminals = showActivity ? live.terminals : []
        let running = activityCounts(terminals).running
        guard let summary = summary else { return LineCounts(open: nil, needs: nil, running: running, updates: calm.updates?.unread) }
        let keys = Set(summary.needs.map { $0.key })
        let needs = (list?.items ?? []).filter { keys.contains($0.key) }
        return LineCounts(open: summary.unfinished, needs: needsYouCount(needs, terminals: terminals), running: running,
                          updates: calm.updates?.unread)
    }

    private func dragBegan() {
        dragging = true
        cancelHide()
        if overlay == nil { hideDetail() }  // a form stays up, with whatever has been typed
    }

    private func dragEnded() {
        dragging = false
        dropLine(pointer: NSEvent.mouseLocation)
        positionBubble()
        if overlay != nil || lineHolds(NSEvent.mouseLocation) { showDetail() }
    }

    // MARK: Detail panel

    func buildDetail() {
        let root = HoverView(frame: NSRect(x: 0, y: 0, width: detailWidth, height: 120))
        root.onEnter = { [weak self] in self?.pointerEntered() }
        root.onExit = { [weak self] in self?.pointerExited() }
        detailRoot = root

        let background = makeBackground(radius: 12)
        background.frame = root.bounds
        root.addSubview(background)

        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 5
        stack.edgeInsets = NSEdgeInsets(top: detailPadding, left: detailPadding, bottom: detailPadding, right: detailPadding)
        stack.translatesAutoresizingMaskIntoConstraints = false
        documentView.frame = NSRect(x: 0, y: 0, width: detailWidth, height: 120)
        documentView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: documentView.topAnchor),
            stack.leadingAnchor.constraint(equalTo: documentView.leadingAnchor),
            stack.widthAnchor.constraint(equalToConstant: detailWidth),
        ])

        scrollView.frame = root.bounds
        scrollView.autoresizingMask = [.width, .height]
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay
        scrollView.documentView = documentView
        root.addSubview(scrollView)
        root.menu = makeMenu([])  // the row menu takes over on a row

        plusButton.target = self
        plusButton.action = #selector(plusClicked)
        plusButton.toolTip = L("New task")
        plusButton.setAccessibilityLabel(L("New task"))
        root.addSubview(plusButton)
        root.addSubview(hover.moreButton)
        NSLayoutConstraint.activate([
            hover.moreButton.topAnchor.constraint(equalTo: root.topAnchor, constant: 6),
            hover.moreButton.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -8),
            hover.moreButton.widthAnchor.constraint(equalToConstant: 22),
            hover.moreButton.heightAnchor.constraint(equalToConstant: 22),
            plusButton.topAnchor.constraint(equalTo: root.topAnchor, constant: 6),
            plusButton.trailingAnchor.constraint(equalTo: hover.moreButton.leadingAnchor, constant: -2),
            plusButton.widthAnchor.constraint(equalToConstant: 22),
            plusButton.heightAnchor.constraint(equalToConstant: 22),
        ])

        insertionLine.wantsLayer = true
        insertionLine.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        insertionLine.layer?.cornerRadius = 1
        insertionLine.isHidden = true
        documentView.addSubview(insertionLine)

        dropHighlight.wantsLayer = true
        dropHighlight.layer?.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.18).cgColor
        dropHighlight.layer?.borderColor = NSColor.controlAccentColor.cgColor
        dropHighlight.layer?.borderWidth = 1
        dropHighlight.layer?.cornerRadius = 5
        dropHighlight.isHidden = true
        dropHint.font = .systemFont(ofSize: 10, weight: .semibold)
        dropHint.textColor = .controlAccentColor
        dropHint.alignment = .right
        dropHint.lineBreakMode = .byTruncatingHead
        dropHighlight.addSubview(dropHint)
        documentView.addSubview(dropHighlight, positioned: .below, relativeTo: stack)
        documentView.addSubview(insertionLine, positioned: .above, relativeTo: nil)  // over the highlight and the rows

        toast.wantsLayer = true
        toast.layer?.backgroundColor = NSColor.systemRed.withAlphaComponent(0.92).cgColor
        toast.layer?.cornerRadius = 6
        toast.isHidden = true
        toast.translatesAutoresizingMaskIntoConstraints = false
        toastLabel.font = .systemFont(ofSize: 11, weight: .medium)
        toastLabel.textColor = .white
        toastLabel.lineBreakMode = .byTruncatingTail
        toastLabel.translatesAutoresizingMaskIntoConstraints = false
        toast.addSubview(toastLabel)
        root.addSubview(toast)
        NSLayoutConstraint.activate([
            toast.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 8),
            toast.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -8),
            toast.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -8),
            toast.heightAnchor.constraint(equalToConstant: 24),
            toastLabel.leadingAnchor.constraint(equalTo: toast.leadingAnchor, constant: 8),
            toastLabel.trailingAnchor.constraint(equalTo: toast.trailingAnchor, constant: -8),
            toastLabel.centerYAnchor.constraint(equalTo: toast.centerYAnchor),
        ])
        installSearchBar(in: root)  // Part D
        detail.contentView = root
        rebuildDetail()
    }

    private func makeField(_ text: NSAttributedString, width: CGFloat = detailWidth - detailPadding * 2) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: "")
        field.attributedStringValue = text
        field.maximumNumberOfLines = 4
        field.cell?.truncatesLastVisibleLine = true
        field.preferredMaxLayoutWidth = width
        field.translatesAutoresizingMaskIntoConstraints = false
        field.widthAnchor.constraint(equalToConstant: width).isActive = true
        return field
    }

    @discardableResult
    func addLine(_ text: NSAttributedString, after spacing: CGFloat = 5) -> NSView {
        let field = makeField(text)
        stack.addArrangedSubview(field)
        stack.setCustomSpacing(spacing, after: field)
        return field
    }

    /// One row: the title on its own line (one line, an ellipsis when it does not fit), then at its right end the
    /// row's icon buttons and the engine tag; under it, smaller and muted, the custom status and what is pending (or
    /// why it needs you, or its result), at most two lines. A sub-task is indented under its parent with a "\u{2514}".
    /// The full title and second line are the row's tooltip and accessibility label.
    func addRow(_ row: Row, after spacing: CGFloat, actionsAlwaysShown: Bool) {
        let fullWidth = detailWidth - detailPadding * 2
        let view = TaskRowView()
        view.translatesAutoresizingMaskIntoConstraints = false
        view.widthAnchor.constraint(equalToConstant: fullWidth).isActive = true
        let key = row.key
        let indent = rowIndent(row)
        // Part H: a Needs you row with an ask has text buttons under it instead of icons on its title line.
        let asks = row.ask.map { _ in rowAskEntries(row) } ?? []
        let actions = rowButtons(row)
        let buttons = row.ask != nil ? asks.map { makeAskButton($0, key) } : actions.map { $0 == .link ? makeLinkButton(row) : makeActionButton($0, key) }
        view.actionButtons = buttons

        let titleField = NSTextField(labelWithAttributedString: rowTitleText(row))
        titleField.lineBreakMode = .byTruncatingTail
        titleField.maximumNumberOfLines = 1
        titleField.cell?.truncatesLastVisibleLine = true
        titleField.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        titleField.setContentHuggingPriority(.init(1), for: .horizontal)
        titleField.setAccessibilityElement(false)
        var lineViews: [NSView] = rowMarkView(row).map { [$0, titleField] } ?? [titleField]  // Part G: the symbol of a scheduled task
        if row.ask == nil { lineViews += buttons }
        // In place of the action buttons while the row's action is out (setPending).
        let spinner = (row.ask != nil ? buttons.map { $0.rowAction } : actions).contains { !$0.opensOnly } ? makeRowSpinner() : nil
        if let spinner = spinner, row.ask == nil { lineViews.append(spinner) }
        view.spinner = spinner
        if let tag = row.tag { lineViews.append(EnginePill(tag)) }
        let line = NSStackView(views: lineViews)
        line.orientation = .horizontal
        line.alignment = .centerY
        line.spacing = 1
        line.setCustomSpacing(6, after: titleField)
        if lineViews.first !== titleField, let mark = lineViews.first { line.setCustomSpacing(3, after: mark) }
        if row.ask == nil, let last = buttons.last, row.tag != nil { line.setCustomSpacing(5, after: last) }
        if row.ask == nil, let spinner = spinner, row.tag != nil { line.setCustomSpacing(5, after: spinner) }
        line.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(line)
        let lineHeight: CGFloat = (buttons.isEmpty || row.ask != nil) && row.tag == nil ? 16 : rowIconSize
        NSLayoutConstraint.activate([
            line.topAnchor.constraint(equalTo: view.topAnchor),
            line.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            line.widthAnchor.constraint(equalToConstant: fullWidth),
            line.heightAnchor.constraint(equalToConstant: lineHeight),
        ])
        let second = row.ask.map { [L($0.label), askText($0).oneLine].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ") } ?? rowSecondLine(row)
        if row.ask != nil {
            addAskBlock(row, to: view, under: line, buttons: buttons, indent: indent, width: fullWidth - indent)
        } else if second.isEmpty {
            line.bottomAnchor.constraint(equalTo: view.bottomAnchor).isActive = true
        } else {
            let width = fullWidth - indent
            let field = NSTextField(wrappingLabelWithString: second)
            field.font = .systemFont(ofSize: 11)
            field.textColor = .secondaryLabelColor
            field.maximumNumberOfLines = 2
            field.lineBreakMode = .byWordWrapping  // two lines at most, the second cut with an ellipsis
            field.cell?.truncatesLastVisibleLine = true
            field.preferredMaxLayoutWidth = width
            field.setAccessibilityElement(false)
            field.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(field)
            NSLayoutConstraint.activate([
                field.topAnchor.constraint(equalTo: line.bottomAnchor, constant: 0),
                field.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: indent),
                field.widthAnchor.constraint(equalToConstant: width),
                field.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            ])
        }
        let full = (row.title.isEmpty ? "\u{2013}" : row.title) + (second.isEmpty ? "" : "\n" + second)
        view.toolTip = full + "\n" + L("Click to open details")
        view.setAccessibilityElement(true)
        view.setAccessibilityRole(.group)
        view.setAccessibilityLabel(full.replacingOccurrences(of: "\n", with: ". "))
        // A click opens the details: VoiceOver's press does the same, and it is the last of the row's actions.
        view.setAccessibilityHelp(L("Open details"))
        view.onOpen = { [weak self] in self?.openItemPage(key) }
        view.setAccessibilityCustomActions(rowAllActions(row).map { entry in
            let action = entry.action
            return NSAccessibilityCustomAction(name: action == .link ? L("Open link: {1}", row.linkTitle) : entry.label) { [weak self] in
                guard let self = self else { return false }
                self.performRowAction(key, action)
                return true
            }
        } + [NSAccessibilityCustomAction(name: L("Open details")) { [weak self] in
            guard let self = self else { return false }
            self.openItemPage(key)
            return true
        }])
        view.actionsAlwaysShown = actionsAlwaysShown || alwaysShowRowActions()
        view.onPress = { [weak self] in self?.rowPressed(key) }
        view.onDragBegin = { [weak self] in self?.rowDragBegan(key) }
        view.onDragMove = { [weak self] event in self?.rowDragMoved(event) }
        view.onDragEnd = { [weak self] in self?.rowDragEnded() }
        view.onRelease = { [weak self] in self?.rowReleased(key) }
        view.contextMenu = { [weak self] in self?.rowMenu(key) }
        view.actionButtons.forEach { $0.contextMenu = view.contextMenu }
        stack.addArrangedSubview(view)
        stack.setCustomSpacing(spacing, after: view)
        rowViews[key] = view
    }

    /// The ask of a row (Part H): its label and words in two lines, then its text buttons.
    private func addAskBlock(_ row: Row, to view: TaskRowView, under line: NSView, buttons: [ActionButton], indent: CGFloat, width: CGFloat) {
        guard let ask = row.ask else { return }
        let text = NSMutableAttributedString(string: L(ask.label), attributes: [
            .font: NSFont.systemFont(ofSize: 11, weight: .semibold), .foregroundColor: NSColor.labelColor])
        text.append(NSAttributedString(string: " \u{00B7} " + askText(ask).oneLine, attributes: [
            .font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.labelColor]))
        let field = NSTextField(wrappingLabelWithString: "")
        field.attributedStringValue = text
        field.maximumNumberOfLines = 2
        field.lineBreakMode = .byWordWrapping
        field.cell?.truncatesLastVisibleLine = true
        field.preferredMaxLayoutWidth = width
        field.setAccessibilityElement(false)
        field.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(field)
        let bar = NSStackView(views: buttons + (view.spinner.map { [$0 as NSView] } ?? []))
        bar.orientation = .horizontal
        bar.alignment = .centerY
        bar.spacing = 12
        bar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bar)
        NSLayoutConstraint.activate([
            field.topAnchor.constraint(equalTo: line.bottomAnchor, constant: 0),
            field.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: indent),
            field.widthAnchor.constraint(equalToConstant: width),
            bar.topAnchor.constraint(equalTo: field.bottomAnchor, constant: 4),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: indent),
            bar.heightAnchor.constraint(equalToConstant: 20),
            bar.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    private func makeAskButton(_ entry: AskEntry, _ key: String) -> ActionButton {
        wireRowButton(AskButton(entry, filled: false), key)
    }

    /// Open link: the tooltip is the link's label, else its address; a click opens it and never reaches the row.
    private func makeLinkButton(_ row: Row) -> ActionButton {
        let button = makeActionButton(.link, row.key)
        button.toolTip = row.linkTitle
        button.setAccessibilityLabel(L("Open link: {1}", row.linkTitle))
        return button
    }

    private func makeActionButton(_ action: RowAction, _ key: String) -> ActionButton {
        wireRowButton(ActionButton(action, icon: true), key)
    }

    private func wireRowButton(_ button: ActionButton, _ key: String) -> ActionButton {
        button.target = self
        button.action = #selector(actionButtonClicked(_:))
        button.identifier = NSUserInterfaceItemIdentifier(key)
        button.onPress = { [weak self] in self?.actionButtonPressed() }
        button.onRelease = { [weak self] in self?.actionButtonReleased() }
        return button
    }

    func plain(_ text: String, size: CGFloat = 12, weight: NSFont.Weight = .regular,
                       color: NSColor = .labelColor) -> NSAttributedString {
        NSAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: size, weight: weight),
            .foregroundColor: color,
        ])
    }

    /// The "\u{2514}" mark of a sub-task with its indent (three spaces a level beyond the first, at most three levels).
    private func childPrefix(_ row: Row) -> NSAttributedString? {
        guard row.isChild else { return nil }
        return plain(String(repeating: "   ", count: min(row.depth, 3) - 1) + "\u{2514} ", color: .secondaryLabelColor)
    }

    /// Where the title starts after the sub-task mark; the second line starts there too.
    private func rowIndent(_ row: Row) -> CGFloat {
        childPrefix(row).map { ceil($0.size().width) } ?? 0
    }

    /// The title line's text: the sub-task mark and the title, on one line.
    private func rowTitleText(_ row: Row) -> NSAttributedString {
        let out = NSMutableAttributedString()
        if let prefix = childPrefix(row) { out.append(prefix) }
        if row.mark != .none, rowMarkImage(row.mark) == nil { out.append(plain(row.mark.glyph + " ", color: .secondaryLabelColor)) }  // no symbols
        out.append(plain(row.title.isEmpty ? "\u{2013}" : row.title))
        out.addAttribute(.paragraphStyle, value: truncating, range: NSRange(location: 0, length: out.length))
        return out
    }

    /// The second line: the custom status, then what is pending, else why it needs you, else its result. A scheduled task
    /// shows its schedule line instead (Part G), except in Needs you, where why it needs you comes first.
    private func rowSecondLine(_ row: Row) -> String {
        let needsYou = !row.actions.isEmpty && !row.detail.isEmpty
        return [row.custom, row.schedule.isEmpty || needsYou ? row.detail : row.schedule].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
    }

    private func addSection(_ title: String, _ rows: [Row], _ section: Section, empty: String) {
        let header = SectionHeaderView(title: title, count: rows.isEmpty ? nil : rows.count, color: sectionColor(section),
                                       width: detailWidth - detailPadding * 2)
        stack.addArrangedSubview(header)
        stack.setCustomSpacing(rows.isEmpty ? 2 : 3, after: header)
        sectionHeaders[section] = header
        if rows.isEmpty {
            addLine(plain(empty, size: 11, color: .tertiaryLabelColor), after: 10)
            return
        }
        sectionTitles[rows[0].key] = header
        for (index, row) in rows.enumerated() {
            addRow(row, after: index == rows.count - 1 ? 10 : 5, actionsAlwaysShown: section == .needs)
        }
    }

    func rebuildDetail() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        rowViews = [:]
        sectionTitles = [:]
        sectionHeaders = [:]
        addActivitySection()
        if let summary = summary {
            let shown = searchResult(summary)  // Part D: the rows the search field leaves
            addSection(L("Needs you"), shown.needs, .needs, empty: shown.empty ?? L("Nothing needs you"))
            addSection(L("Working"), shown.working, .working, empty: shown.empty ?? L("None"))
            addSection(L("To do"), shown.todo, .todo, empty: shown.empty ?? L("None"))
            // Part G: the tasks that wait for their time, only when there are some.
            if !shown.scheduled.isEmpty { addSection(L("Scheduled"), shown.scheduled, .scheduled, empty: "") }
            if !shown.recurring.isEmpty { addSection(L("Recurring"), shown.recurring, .recurring, empty: "") }
            addFinishedGroup(shown, after: summary.failed.isEmpty ? 5 : 8)  // Part D: the Finished group
            addUpdatesSection()  // Part H
            for name in summary.failed {
                addLine(plain(L("Could not load {1}", name), size: 11, color: .tertiaryLabelColor), after: 3)
            }
        } else {
            addLine(plain(problem ?? L("Could not reach T-Agent"), color: .secondaryLabelColor))
        }
        syncActionButtons()
        updateHeading()  // Part D: "Tasks" and the count in the top row
        stack.layoutSubtreeIfNeeded()
        let listHeight = ceil(stack.fittingSize.height)
        contentHeight = listHeight + searchBarHeight  // Part D: the search field above the list
        documentView.setFrameSize(NSSize(width: detailWidth, height: listHeight))
    }

    func positionDetail() {
        guard hover.drag == nil else { return }  // the panel moves with the line under the pointer
        let visible = lineVisibleFrame()
        let height = min(max(contentHeight, overlay?.preferredHeight ?? 0), detailMaxHeight, visible.height - screenMargin * 2)
        detail.setFrame(detailFrame(height: height, line: widget.frame, visible: visible), display: !options.offscreen)
        if !options.offscreen { detail.invalidateShadow() }
        positionBubble()  // beside the panel now, so the two never overlap
    }

    func hideDetail() {
        detailShown = false
        detail.orderOut(nil)
        positionBubble()  // back beside the window
    }

    func showDetail() {
        cancelHide()
        closeClip(animated: false)  // the panel takes its place
        let wasVisible = detail.isVisible
        positionDetail()
        if !wasVisible {
            scrollView.contentView.scroll(to: .zero)
            scrollView.reflectScrolledClipView(scrollView.contentView)
        }
        orderFront(detail)
        detailShown = true
    }

    func pointerEntered() {
        noteActivity()  // Part D: back to full opacity
        cancelHide()
        if !dragging { showDetail() }
    }

    func pointerExited() {
        guard !holdsPanel else { return }
        cancelHide()
        let timer = Timer(timeInterval: hideDelay, repeats: false) { [weak self] _ in
            self?.hideTimer = nil
            self?.hideDetail()
        }
        RunLoop.main.add(timer, forMode: .common)
        hideTimer = timer
    }

    func cancelHide() {
        hideTimer?.invalidate()
        hideTimer = nil
    }

    // A toast counts so that a failure message is not closed away with the panel while it shows.
    var holdsPanel: Bool {
        dragging || pressedRow != nil || buttonHeld || !actionRows.isEmpty || toastTimer != nil || overlay != nil || menuOpen
            || partD.pinned  // Part D: opened with the shortcut or the search field
    }

    func hideIfPointerOutside() {
        guard !options.offscreen else { return }
        let mouse = NSEvent.mouseLocation
        if !lineHolds(mouse) && !detail.frame.contains(mouse) { pointerExited() }
    }
}

/// The red number: the Needs you items (waiting_user and review), plus the waiting terminals of GET /activity that no
/// Needs you item already stands for. A terminal and an item are the same thing when the item's session
/// (context.tagent, ItemSession) names the same engine, task id and terminal id as the terminal. GET /activity lists
/// only this machine's terminals (engine "local"), so an item of a connected service never takes one; an item without
/// a session takes none; a waiting terminal whose task has no Needs you item (for example one still in Working) counts
/// on its own. Each terminal counts once.
func needsYouCount(_ needs: [WidgetItem], terminals: [ActivityTerminal]) -> Int {
    func key(_ engine: String, _ task: String, _ terminal: String) -> String { engine + "\u{0}" + task + "\u{0}" + terminal }
    let taken = Set(needs.compactMap { item in item.session.map { key($0.engine, $0.taskId, $0.terminalId) } })
    var extra = Set<String>()
    for terminal in terminals where terminal.state == .waiting {
        let id = key(terminal.engine, terminal.taskID, terminal.terminalID)
        if !taken.contains(id) { extra.insert(id) }
    }
    return needs.count + extra.count
}
