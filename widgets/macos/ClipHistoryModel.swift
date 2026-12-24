// T-Attention desktop widget: the clipboard history panel on the controller: its state, requests and actions. See main.swift for the overview and the build.
import AppKit
import ImageIO

// MARK: - Clipboard history: the model
//
// The panel reads and does everything through GET/POST/PUT/DELETE /api/attention/widget/history ("The API of the panel" in
// docs/design/shared-clipboard.md). The last list stays in memory, so the panel opens at once and reads again; nothing is written to disk, nothing of the
// content is logged and nothing is asked while the panel is closed (the request it holds for news ends within 10 s).

extension WidgetAPI {
    func historyRequest(q: String = "", before: Double = 0, limit: Int = ClipPanelMetrics.pageSize) -> URLRequest {
        var query = ["limit=\(limit)"]
        if !q.isEmpty { query.append("q=" + WidgetAPI.encodeKey(q)) }
        if before > 0 { query.append("before=" + String(Int64(before))) }
        return request("GET", "/api/attention/widget/history?" + query.joined(separator: "&"))
    }

    func historyChangesRequest(after: Int, current: String?) -> URLRequest {
        var out = request("GET", "/api/attention/widget/history/changes?after=\(after)&current=\(WidgetAPI.encodeKey(current ?? ""))&wait=\(ClipPanelMetrics.wait)")
        out.timeoutInterval = TimeInterval(ClipPanelMetrics.wait) + 4
        return out
    }

    private func historyEntryPath(_ id: String) -> String { "/api/attention/widget/history/entries/" + WidgetAPI.encodeKey(id) }
    func historyEntryRequest(_ id: String) -> URLRequest { request("GET", historyEntryPath(id)) }
    func historyCopyRequest(_ id: String) -> URLRequest { request("POST", historyEntryPath(id) + "/copy", body: [:]) }
    func historyPinRequest(_ id: String, pinned: Bool) -> URLRequest { request("PUT", historyEntryPath(id) + "/pin", body: ["pinned": pinned]) }
    func historyDeleteRequest(_ id: String) -> URLRequest { request("DELETE", historyEntryPath(id)) }
    func historyRestoreRequest(_ id: String) -> URLRequest { request("POST", historyEntryPath(id) + "/restore", body: [:]) }
    var historyClearRequest: URLRequest { request("DELETE", "/api/attention/widget/history?keep=pins") }
}

/// A picture of a file and its size in pixels, read off the main thread.
func loadClipPicture(_ path: String, _ maxPixels: Int, _ done: @escaping (NSImage?, NSSize?) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
        var image: NSImage?
        var size: NSSize?
        if let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) {
            if let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
               let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int {
                size = NSSize(width: width, height: height)
            }
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                            kCGImageSourceThumbnailMaxPixelSize: maxPixels]
            if let made = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
                image = NSImage(cgImage: made, size: NSSize(width: CGFloat(made.width) / 2, height: CGFloat(made.height) / 2))
            }
        }
        DispatchQueue.main.async { done(image, size) }
    }
}

/// The state of the panel (stored properties cannot live in the extension).
final class ClipHistoryState {
    let panel = makeClipPanel(width: ClipPanelMetrics.width, key: true)
    let preview = makeClipPanel(width: ClipPanelMetrics.previewWidth, key: false)
    var view: ClipPanelView?
    var previewView: ClipPreviewView?

    var appOn = false  // the tick: the app Shared clipboard is on
    var list: ClipListAnswer?  // the last list without a search, kept for the next opening
    var search: (query: String, list: ClipListAnswer)?  // the server's answer to the search
    var unreachable = false
    var query = ""
    var highlight = 0
    var moved = false  // the person moved the highlight since the panel opened
    var confirm = false
    var footer: ClipFooter?  // a message in place of the keys
    var undo: [String] = []  // the deleted ids, newest last
    var busy = false  // a copy is out
    var loadingMore = false
    var hold = ClipHold()

    var open = false
    var generation = 0  // goes up with each opening and closing, so that a late answer finds out
    var listToken = 0
    var searchToken = 0
    var previewToken = 0
    var footerToken = 0
    var watching = false
    var previewShown = false
    var anchor = NSPoint.zero
    var visible = NSRect(x: 0, y: 0, width: 1440, height: 875)
    var monitors: [Any] = []
    var observers: [NSObjectProtocol] = []

    var thumbnails: [String: NSImage] = [:]
    var pictureSizes: [String: NSSize] = [:]
    var wholeTexts: [String: String] = [:]  // of long entries, for the preview; dropped at closing
    /// Seams for --self-test and --render-sample.
    var loadPicture: (String, Int, @escaping (NSImage?, NSSize?) -> Void) -> Void = loadClipPicture
    var later: (TimeInterval, @escaping () -> Void) -> Void = { delay, work in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work) }
    var pointer: () -> NSPoint = { NSEvent.mouseLocation }
    var screenFrame: (NSPoint) -> NSRect = { point in
        (NSScreen.screens.first { NSMouseInRect(point, $0.frame, false) } ?? NSScreen.main ?? NSScreen.screens.first)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
    }
    var modifiers: () -> NSEvent.ModifierFlags = { NSEvent.modifierFlags }
}

extension WidgetController {
    // MARK: The shortcut and whether it may be there

    /// The shortcut is registered while the preference, the window's shortcuts and the app are on (never offscreen).
    var clipShortcutWanted: Bool { partD.prefs.hotkeys && partD.prefs.clipHistory && clipHistory.appOn }

    func syncClipShortcut() {
        if !options.offscreen { partD.hotKeys.setClipHistory(clipShortcutWanted) }
        if !partD.prefs.clipHistory || (!clipHistory.appOn && clipHistory.open) { closeClipHistory() }
    }

    /// Every tick says whether the app is on; a tick that fails keeps what was.
    func setClipHistoryApp(_ on: Bool) {
        guard on != clipHistory.appOn else { return }
        clipHistory.appOn = on
        if !on { clipHistory.list = nil }
        syncClipShortcut()
    }

    /// Shift+Command+V: opens, closes, or (while the modifiers are still held) moves down.
    func clipShortcutPressed() {
        noteActivity()
        let state = clipHistory
        guard state.open else { return openClipHistory() }
        guard state.hold.holding else { return closeClipHistory() }
        let count = clipShownRows().count
        setClipHighlight(state.hold.pressed(state.highlight, count), reveal: true)
    }

    // MARK: Opening and closing

    func openClipHistory() {
        let state = clipHistory
        guard !state.open else { return }
        closeClip(animated: false)
        unpinPanel()
        state.open = true
        state.generation += 1
        state.query = ""
        state.search = nil
        state.unreachable = false
        state.confirm = false
        state.footer = nil
        state.undo = []
        state.busy = false
        state.loadingMore = false
        state.previewShown = false
        state.moved = false
        state.highlight = 0
        state.hold = ClipHold(holding: clipModifiersHeld(state.modifiers()), moved: false)
        state.anchor = state.pointer()
        state.visible = state.screenFrame(state.anchor)

        let view = ClipPanelView(frame: NSRect(x: 0, y: 0, width: ClipPanelMetrics.width, height: 100))
        view.thumbnails = state.thumbnails
        view.field.delegate = self
        view.onPick = { [weak self] index, option in self?.chooseClip(at: index, paste: option) }
        view.onHover = { [weak self] index in self?.setClipHighlight(index, reveal: false) }
        view.onClearSearch = { [weak self] in self?.setClipQuery("", field: true) }
        view.onRetry = { [weak self] in self?.retryClipHistory() }
        view.onOpenPage = { [weak self] in self?.openClipPage() }
        view.onOpenSettings = { [weak self] in self?.clips.paster?.askPermission() }
        view.onConfirm = { [weak self] clear in self?.answerClipClear(clear) }
        state.view = view
        state.panel.contentView = view
        state.panel.title = L("Clipboard history")
        state.panel.setAccessibilityLabel(L("Clipboard history"))
        rebuildClipHistory()
        view.reveal(0)
        orderFront(state.panel)
        if !options.offscreen {
            state.panel.makeKey()  // does not activate this app: the other app stays frontmost
            state.panel.makeFirstResponder(view.field)
            view.list.forgetPointer()
            watchClipEvents()
        }
        loadClipHistory()
        armClipPreview()
    }

    func closeClipHistory() {
        let state = clipHistory
        guard state.open else { return }
        state.open = false
        state.generation += 1
        state.hold = ClipHold()
        state.query = ""
        state.search = nil
        state.undo = []
        state.wholeTexts = [:]
        state.thumbnails = state.thumbnails.filter { !$0.key.hasPrefix("preview:") }  // the large ones
        state.watching = false
        hideClipPreview()
        unwatchClipEvents()
        state.panel.makeFirstResponder(nil)
        state.panel.orderOut(nil)
        state.panel.contentView = nil
        state.view = nil
    }

    // MARK: What is shown

    /// The list of the search: the server's answer once it is there, else the loaded rows that match.
    func clipShownList() -> ClipListAnswer? {
        let state = clipHistory
        if !state.query.isEmpty, let search = state.search, search.query == state.query { return search.list }
        return state.list.map { clipFiltered($0, state.query) }
    }

    /// The rows in order: the pinned ones, then the history.
    func clipShownRows() -> [ClipRow] {
        clipShownList().map { $0.pins + $0.entries } ?? []
    }

    private func clipContent() -> ClipPanelContent {
        let state = clipHistory
        let shown = clipShownList()
        let pins = shown?.pins ?? []
        let history = shown?.entries ?? []
        let current = state.list?.current
        var rows: [ClipRowContent] = pins.map { ClipRowContent(row: $0, hint: clipHint($0, historyIndex: nil), current: $0.id == current, query: state.query, separatorAbove: false) }
        rows += history.enumerated().map { index, row in
            ClipRowContent(row: row, hint: clipHint(row, historyIndex: index), current: row.id == current, query: state.query,
                           separatorAbove: index == 0 && !pins.isEmpty)
        }
        state.highlight = max(0, min(state.highlight, rows.count - 1))
        var panelState = ClipPanelState.list
        if state.unreachable {
            panelState = .unreachable
        } else if state.list?.enabled == false {
            panelState = .off
        } else if state.list == nil {
            panelState = .loading
        } else if rows.isEmpty {
            panelState = state.query.isEmpty ? .empty : .noMatch
        }
        var footer = ClipFooter.hidden
        if panelState == .list || panelState == .empty || panelState == .noMatch {
            let row = panelState == .list ? rows[state.highlight].row : nil
            footer = state.footer ?? .keys(pinned: !(row?.pin.isEmpty ?? true), hasRow: row != nil, total: state.list?.total ?? 0)
        }
        return ClipPanelContent(state: panelState, rows: rows, highlight: state.highlight, footer: footer, confirm: state.confirm)
    }

    func rebuildClipHistory() {
        let state = clipHistory
        guard state.open, let view = state.view else { return }
        view.thumbnails = state.thumbnails
        let height = view.show(clipContent(), maxHeight: clipPanelMaxHeight(state.visible))
        let frame = clipPanelFrame(anchor: state.anchor, size: NSSize(width: ClipPanelMetrics.width, height: height), visible: state.visible)
        state.panel.setFrame(frame, display: !options.offscreen)
        if !options.offscreen { state.panel.invalidateShadow() }
        loadClipThumbnails()
        if state.previewShown { showClipPreview() }
    }

    private func loadClipThumbnails() {
        let state = clipHistory
        for row in clipShownRows() {
            guard let path = row.image, state.thumbnails[path] == nil else { continue }
            state.thumbnails[path] = NSImage(size: .zero)  // asked once
            let generation = state.generation
            state.loadPicture(path, Int(ClipPanelMetrics.thumbnailWidth * 2)) { [weak self] image, size in
                guard let self = self else { return }
                if let size = size { state.pictureSizes[path] = size }
                guard let image = image else { return }
                state.thumbnails[path] = image
                if state.open && generation == state.generation { self.rebuildClipHistory() }
            }
        }
    }

    func setClipHighlight(_ index: Int, reveal: Bool) {
        let state = clipHistory
        let count = clipShownRows().count
        let next = max(0, min(index, count - 1))
        guard state.open, count > 0 else { return }
        state.moved = true
        guard next != state.highlight else { return }
        state.highlight = next
        rebuildClipHistory()
        if reveal { state.view?.reveal(next) }
        if let view = state.view, next < view.list.rows.count { announce(clipRowSpeech(view.list.rows[next].content)) }
        if !state.previewShown { armClipPreview() }
    }

    // MARK: Data

    /// The first page (or as many rows as are shown) without a search. `keep`: the row that stays highlighted.
    func loadClipHistory(keep: String? = nil) {
        let state = clipHistory
        guard state.open else { return }
        state.listToken += 1
        let token = state.listToken
        let generation = state.generation
        let limit = max(ClipPanelMetrics.pageSize, min(ClipPanelMetrics.pageMaximum, state.list?.entries.count ?? 0))
        perform(api.historyRequest(limit: limit)) { [weak self] data, code, _ in
            guard let self = self, token == state.listToken, generation == state.generation else { return }
            let wanted = keep ?? (state.moved && state.highlight < self.clipShownRows().count ? self.clipShownRows()[state.highlight].id : nil)
            guard (200..<300).contains(code), let answer = data.flatMap(decodeClipList) else {
                state.unreachable = true
                return self.rebuildClipHistory()
            }
            state.unreachable = false
            state.list = answer
            if !clipNeedsServerSearch(answer) { state.search = nil }  // the loaded rows say all again
            self.restoreClipHighlight(wanted)
            self.rebuildClipHistory()
            if keep != nil { state.view?.reveal(state.highlight) }
            if answer.enabled { self.watchClipChanges() }
            self.searchClipServer()
        }
    }

    private func restoreClipHighlight(_ id: String?) {
        guard let id = id, let index = clipShownRows().firstIndex(where: { $0.id == id }) else { return }
        clipHistory.highlight = index
    }

    func retryClipHistory() {
        let state = clipHistory
        state.unreachable = false
        state.list = nil
        rebuildClipHistory()
        loadClipHistory()
    }

    /// Told of a new entry, a delete or another clipboard while the panel is open.
    private func watchClipChanges() {
        let state = clipHistory
        guard state.open, !state.watching, let list = state.list, list.enabled else { return }
        state.watching = true
        let generation = state.generation
        let asked = now()
        perform(api.historyChangesRequest(after: list.seq, current: list.current)) { [weak self] data, code, _ in
            guard let self = self, generation == state.generation else { return }
            state.watching = false
            guard (200..<300).contains(code), let data = data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let seq = looseNumber(object["seq"]) else {
                return state.later(5) { [weak self] in if generation == state.generation { self?.watchClipChanges() } }
            }
            let current = object["current"] as? String
            let enabled = jsonBool(object["enabled"]) ?? true
            if Int(seq) != state.list?.seq || current != state.list?.current || enabled != state.list?.enabled {
                self.loadClipHistory()  // it watches again after the list
            } else if self.now().timeIntervalSince(asked) < 1 {
                state.later(1) { [weak self] in if generation == state.generation { self?.watchClipChanges() } }  // never a tight loop
            } else {
                self.watchClipChanges()
            }
        }
    }

    /// The search field changed (`field`: put the text into it as well). The loaded rows filter at once; the server's search follows when they do not
    /// say everything.
    func setClipQuery(_ text: String, field: Bool = false) {
        let state = clipHistory
        guard state.open else { return }
        if field { state.view?.field.stringValue = text }
        let query = text.trimmed
        state.footer = nil
        if query == state.query { return rebuildClipHistory() }
        state.query = query
        state.search = nil
        state.searchToken += 1
        state.highlight = 0
        state.moved = false
        rebuildClipHistory()
        state.view?.reveal(0)
        searchClipServer()
        if !state.previewShown { armClipPreview() }
    }

    private func searchClipServer() {
        let state = clipHistory
        let query = state.query
        guard !query.isEmpty, let list = state.list, clipNeedsServerSearch(list) else { return }
        state.searchToken += 1
        let token = state.searchToken
        let generation = state.generation
        state.later(ClipPanelMetrics.searchDelay) { [weak self] in
            guard let self = self, token == state.searchToken, generation == state.generation else { return }
            self.perform(self.api.historyRequest(q: query)) { [weak self] data, code, _ in
                guard let self = self, token == state.searchToken, generation == state.generation, (200..<300).contains(code),
                      let answer = data.flatMap(decodeClipList) else { return }
                let kept = state.moved && state.highlight < self.clipShownRows().count ? self.clipShownRows()[state.highlight].id : nil
                state.search = (query, answer)
                self.restoreClipHighlight(kept)
                self.rebuildClipHistory()
            }
        }
    }

    /// The next page, when the end of the list comes into view.
    func loadMoreClips() {
        let state = clipHistory
        guard state.open, !state.loadingMore, let shown = clipShownList(), shown.more, let last = shown.entries.last else { return }
        let query = state.query
        if !query.isEmpty && state.search?.query != query { return }  // the search is not answered yet
        state.loadingMore = true
        let generation = state.generation
        perform(api.historyRequest(q: query, before: last.createdAt)) { [weak self] data, code, _ in
            guard let self = self, generation == state.generation else { return }
            state.loadingMore = false
            guard (200..<300).contains(code), let answer = data.flatMap(decodeClipList), query == state.query else { return }
            func append(_ into: inout ClipListAnswer) {
                let known = Set(into.entries.map { $0.id })
                into.entries += answer.entries.filter { !known.contains($0.id) }
                into.more = answer.more
            }
            if query.isEmpty {
                if state.list != nil { append(&state.list!) }
            } else if state.search != nil {
                append(&state.search!.list)
            }
            self.rebuildClipHistory()
        }
    }

    // MARK: Actions

    private func clipRow(at index: Int) -> ClipRow? {
        let rows = clipShownRows()
        return index >= 0 && index < rows.count ? rows[index] : nil
    }

    var highlightedClip: ClipRow? { clipRow(at: clipHistory.highlight) }

    func chooseClip(at index: Int, paste: Bool) {
        guard let row = clipRow(at: index) else { return }
        chooseClip(row, paste: paste)
    }

    /// Copies the entry to this Mac's clipboard (T-Agent writes it); then closes, and with `paste` sends Command+V to the app in front.
    func chooseClip(_ row: ClipRow, paste: Bool) {
        let state = clipHistory
        guard state.open, !state.busy, !state.confirm else { return }
        state.busy = true
        state.hold = ClipHold()
        let generation = state.generation
        perform(api.historyCopyRequest(row.id)) { [weak self] data, code, error in
            guard let self = self, generation == state.generation else { return }
            state.busy = false
            guard (200..<300).contains(code) else {
                return self.showClipMessage(.message(code == 0 ? L("Could not reach T-Agent") : failureText(data, error)), for: ClipPanelMetrics.errorMessage)
            }
            state.list?.current = row.id
            state.search?.list.current = row.id
            guard paste else { return self.closeClipHistory() }
            guard let paster = self.clips.paster, paster.trusted else {
                return self.showClipMessage(.pasteDenied, for: nil)
            }
            self.closeClipHistory()
            state.later(ClipPanelMetrics.pasteDelay) { paster.postPaste() }
        }
    }

    /// A message in the footer; `for` nil: it stays until something else happens.
    func showClipMessage(_ footer: ClipFooter, for seconds: TimeInterval?) {
        let state = clipHistory
        state.footer = footer
        state.footerToken += 1
        let token = state.footerToken
        let generation = state.generation
        rebuildClipHistory()
        guard let seconds = seconds else { return }
        state.later(seconds) { [weak self] in
            guard let self = self, token == state.footerToken, generation == state.generation else { return }
            state.footer = nil
            self.rebuildClipHistory()
        }
    }

    private func clipFailed(_ data: Data?, _ code: Int, _ error: Error?) {
        showClipMessage(.message(code == 0 ? L("Could not reach T-Agent") : failureText(data, error)), for: ClipPanelMetrics.errorMessage)
    }

    func toggleClipPin() {
        let state = clipHistory
        guard let row = highlightedClip, !state.busy else { return }
        let generation = state.generation
        perform(api.historyPinRequest(row.id, pinned: row.pin.isEmpty)) { [weak self] data, code, error in
            guard let self = self, generation == state.generation else { return }
            guard (200..<300).contains(code) else { return self.clipFailed(data, code, error) }
            state.footer = nil
            state.search = nil  // the pins of a search moved too: the list says where the entry is now
            self.loadClipHistory(keep: row.id)
        }
    }

    func deleteHighlightedClip() {
        let state = clipHistory
        guard let row = highlightedClip, !state.busy else { return }
        let generation = state.generation
        func drop(_ list: inout ClipListAnswer) {
            list.pins.removeAll { $0.id == row.id }
            list.entries.removeAll { $0.id == row.id }
        }
        if state.list != nil {
            drop(&state.list!)
            state.list!.total = max(0, state.list!.total - 1)
        }
        if state.search != nil { drop(&state.search!.list) }
        state.undo.append(row.id)
        showClipMessage(.deleted, for: ClipPanelMetrics.deletedMessage)
        state.view?.reveal(state.highlight)
        perform(api.historyDeleteRequest(row.id)) { [weak self] data, code, error in
            guard let self = self, generation == state.generation, !(200..<300).contains(code) else { return }
            state.undo.removeAll { $0 == row.id }
            self.clipFailed(data, code, error)
            self.loadClipHistory()
        }
    }

    func undoClipDelete() {
        let state = clipHistory
        guard let id = state.undo.popLast() else { return }
        let generation = state.generation
        perform(api.historyRestoreRequest(id)) { [weak self] data, code, error in
            guard let self = self, generation == state.generation else { return }
            guard (200..<300).contains(code) else { return self.clipFailed(data, code, error) }
            state.footer = nil
            state.search = nil
            self.loadClipHistory(keep: id)
        }
    }

    func askClipClear() {
        let state = clipHistory
        guard state.open, state.list?.enabled == true else { return }
        state.confirm = true
        state.previewToken += 1
        hideClipPreview()
        rebuildClipHistory()
    }

    func answerClipClear(_ clear: Bool) {
        let state = clipHistory
        guard state.confirm else { return }
        state.confirm = false
        rebuildClipHistory()
        guard clear else { return }
        let generation = state.generation
        perform(api.historyClearRequest) { [weak self] data, code, error in
            guard let self = self, generation == state.generation else { return }
            guard (200..<300).contains(code) else { return self.clipFailed(data, code, error) }
            state.undo = []
            state.footer = nil
            state.search = nil
            state.highlight = 0
            state.moved = false
            state.list = nil
            self.rebuildClipHistory()
            self.loadClipHistory()
        }
    }

    func openClipPage() {
        guard let url = linkTarget("/?clipboard=1", base: api.base) else { return }
        closeClipHistory()
        openPage(url)
    }

    // MARK: The preview

    /// 1.5 s after the highlight moved; another move before then starts again.
    func armClipPreview() {
        let state = clipHistory
        state.previewToken += 1
        let token = state.previewToken
        let generation = state.generation
        state.later(ClipPanelMetrics.previewDelay) { [weak self] in
            guard let self = self, token == state.previewToken, generation == state.generation, !state.confirm else { return }
            state.previewShown = true
            self.showClipPreview()
        }
    }

    /// Command+Y. Hidden that way it comes back with the next move of the highlight.
    func toggleClipPreview() {
        let state = clipHistory
        state.previewToken += 1
        if state.previewShown { return hideClipPreview() }
        state.previewShown = true
        showClipPreview()
    }

    func hideClipPreview() {
        let state = clipHistory
        state.previewShown = false
        state.preview.orderOut(nil)
    }

    private func clipMeta(_ row: ClipRow) -> [String] {
        var meta = [L("Copied on: {1}", row.device), L("Copied: {1}", clipTime(row.createdAt, now: now()))]
        if row.isPicture {
            let size = row.image.flatMap { clipHistory.pictureSizes[$0] }
            meta.append(L("Size: {1} x {2}, {3}", size.map { String(Int($0.width)) } ?? "?", size.map { String(Int($0.height)) } ?? "?", clipSizeText(row.size)))
        }
        return meta
    }

    /// The preview of the highlighted entry: the text of the row, or the whole of a long one (asked once); a picture from its file.
    func showClipPreview() {
        let state = clipHistory
        guard state.open, state.previewShown, !state.confirm, !state.unreachable, state.list?.enabled == true, let row = highlightedClip else {
            state.preview.orderOut(nil)
            return
        }
        var content = ClipPreviewContent(text: nil, image: nil, meta: [])
        if row.isPicture {
            if let path = row.image {
                let key = "preview:" + path
                if state.thumbnails[key] == nil {
                    state.thumbnails[key] = NSImage(size: .zero)  // asked once
                    let generation = state.generation
                    state.loadPicture(path, Int(ClipPanelMetrics.previewWidth * 2)) { [weak self] image, size in
                        if let size = size { state.pictureSizes[path] = size }
                        guard let image = image else { return }
                        state.thumbnails[key] = image
                        if generation == state.generation { self?.showClipPreview() }
                    }
                }
                content.image = state.thumbnails[key].flatMap { $0.size == .zero ? nil : $0 }
            }
        } else if let whole = state.wholeTexts[row.id] {
            content.text = whole
        } else {
            content.text = row.truncated ? row.text + "\u{2026}" : row.text
            if row.truncated {
                let generation = state.generation
                state.wholeTexts[row.id] = content.text
                perform(api.historyEntryRequest(row.id)) { [weak self] data, code, _ in
                    guard (200..<300).contains(code), let data = data, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                          let entry = decodeClipRow(object["entry"]), generation == state.generation else { return }
                    state.wholeTexts[row.id] = entry.truncated ? entry.text + "\u{2026}" : entry.text
                    self?.showClipPreview()
                }
                content.text = state.wholeTexts[row.id]
            }
        }
        content.meta = clipMeta(row)  // after the picture, whose size it names
        let view = state.previewView ?? ClipPreviewView(frame: .zero)
        state.previewView = view
        let height = view.show(content, maxHeight: clipPanelMaxHeight(state.visible))
        let frame = clipPreviewFrame(panel: state.panel.frame, size: NSSize(width: ClipPanelMetrics.previewWidth, height: height), visible: state.visible)
        if state.preview.contentView !== view { state.preview.contentView = view }
        state.preview.setFrame(frame, display: !options.offscreen)
        if !options.offscreen { state.preview.invalidateShadow() }
        orderFront(state.preview)
    }
}

// MARK: The search field

extension WidgetController: NSTextFieldDelegate {
    func controlTextDidChange(_ notification: Notification) {
        guard let field = notification.object as? NSTextField, field === clipHistory.view?.field else { return }
        // While an input method composes (Chinese), the text in the field is not yet what the person typed.
        if (field.currentEditor() as? NSTextView)?.hasMarkedText() == true { return }
        setClipQuery(field.stringValue)
    }
}
