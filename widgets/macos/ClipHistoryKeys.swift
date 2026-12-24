// T-Attention desktop widget: the keys and clicks of the clipboard history panel. See main.swift for the overview and the build.
import AppKit

// MARK: - Clipboard history: events
//
// While the panel is open (never offscreen) it watches: the keys and the held modifiers of its own window (local monitor), clicks outside it (a global
// monitor of mouse downs and a local one; neither needs a permission), and the loss of the keyboard. No event of another app's keys is watched.

extension WidgetController {
    func watchClipEvents() {
        let state = clipHistory
        unwatchClipEvents()
        if let monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .flagsChanged], handler: { [weak self] event in
            guard let self = self, event.window === self.clipHistory.panel else { return event }
            if event.type == .flagsChanged {
                self.clipModifiersChanged(event.modifierFlags)
                return event
            }
            return self.clipKeyDown(event) ? nil : event
        }) { state.monitors.append(monitor) }
        let downs: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let monitor = NSEvent.addGlobalMonitorForEvents(matching: downs, handler: { [weak self] _ in self?.closeClipHistory() }) {
            state.monitors.append(monitor)
        }
        if let monitor = NSEvent.addLocalMonitorForEvents(matching: downs, handler: { [weak self] event in
            if let self = self, event.window !== self.clipHistory.panel, event.window !== self.clipHistory.preview { self.closeClipHistory() }
            return event
        }) { state.monitors.append(monitor) }
        let center = NotificationCenter.default
        state.observers.append(center.addObserver(forName: NSWindow.didResignKeyNotification, object: state.panel, queue: .main) { [weak self] _ in
            self?.closeClipHistory()
        })
        if let clip = state.view?.scroll.contentView {
            clip.postsBoundsChangedNotifications = true
            state.observers.append(center.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: .main) { [weak self, weak clip] _ in
                guard let clip = clip, let document = clip.documentView, clip.bounds.maxY >= document.frame.height - 5 * ClipPanelMetrics.row else { return }
                self?.loadMoreClips()
            })
        }
        // The modifiers may have been let go before the panel had the keyboard.
        state.later(0.1) { [weak self] in
            guard let self = self, state.open else { return }
            self.clipModifiersChanged(state.modifiers())
        }
    }

    func unwatchClipEvents() {
        let state = clipHistory
        state.monitors.forEach { NSEvent.removeMonitor($0) }
        state.monitors = []
        state.observers.forEach { NotificationCenter.default.removeObserver($0) }
        state.observers = []
    }

    /// Letting go of Shift and Command after a second press of V copies the highlighted row and closes.
    func clipModifiersChanged(_ flags: NSEvent.ModifierFlags) {
        let state = clipHistory
        guard state.open, state.hold.holding, !clipModifiersHeld(flags) else { return }
        if state.hold.released() { chooseClip(at: state.highlight, paste: false) }
    }

    func clipKeyDown(_ event: NSEvent) -> Bool {
        let composing = (clipHistory.view?.field.currentEditor() as? NSTextView)?.hasMarkedText() ?? false
        return clipKey(keyCode: event.keyCode, characters: event.charactersIgnoringModifiers ?? "", flags: event.modifierFlags, composing: composing)
    }

    /// A key while the panel has the keyboard; true when it was used.
    func clipKey(keyCode: UInt16, characters: String, flags: NSEvent.ModifierFlags, composing: Bool = false) -> Bool {
        let state = clipHistory
        guard state.open else { return false }
        if state.confirm {
            switch clipConfirmKey(keyCode: keyCode) {
            case .cancel: answerClipClear(false)
            case .activate: answerClipClear(state.view?.confirm?.clear.focused ?? false)
            case .switchFocus: state.view?.confirm?.switchFocus()
            case .swallow: break
            }
            return true
        }
        let letters = Set(clipShownList()?.pins.map { $0.pin } ?? [])
        let action = clipKeyAction(keyCode: keyCode, characters: characters, flags: flags, composing: composing, letters: letters, canUndo: !state.undo.isEmpty)
        switch action {
        case .pass: return false
        case .close: closeClipHistory()
        case .next, .previous, .first, .last: setClipHighlight(clipMove(state.highlight, clipShownRows().count, action), reveal: true)
        case .choose(let paste): chooseClip(at: state.highlight, paste: paste)
        case .number(let number, let paste):
            if let history = clipShownList()?.entries, number <= history.count { chooseClip(history[number - 1], paste: paste) }
        case .letter(let letter, let paste):
            if let row = clipShownList()?.pins.first(where: { $0.pin == letter }) { chooseClip(row, paste: paste) }
        case .togglePin: toggleClipPin()
        case .delete: deleteHighlightedClip()
        case .clear: askClipClear()
        case .clearSearch: setClipQuery("", field: true)
        case .togglePreview: toggleClipPreview()
        case .openPage: openClipPage()
        case .undo: undoClipDelete()
        case .edit(let edit): return editClipSearch(edit)
        }
        return true
    }

    /// Command+A, C, X, V and Z in the search field: this app has no Edit menu to carry them.
    private func editClipSearch(_ edit: ClipEdit) -> Bool {
        guard let editor = clipHistory.view?.field.currentEditor() as? NSTextView else { return false }
        switch edit {
        case .selectAll: editor.selectAll(nil)
        case .copy: editor.copy(nil)
        case .cut: editor.cut(nil)
        case .paste: editor.pasteAsPlainText(nil)
        case .undo: editor.undoManager?.undo()
        }
        return true
    }
}
