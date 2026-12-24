// T-Attention desktop widget: the rules of the clipboard history panel, without a window. See main.swift for the overview and the build.
import AppKit

// MARK: - Clipboard history: rules
//
// The panel of "The history panel on the Mac" in docs/design/shared-clipboard.md (the interaction of the clipboard manager Maccy over the shared
// clipboard). Everything here is plain data in and data out, so --self-test checks it without a window: the answers of the API, which rows are shown,
// the hints at the right, the special marks and the cut in the middle of a row, what a key chord means, the place of the two panels and the
// hold-and-cycle of Shift+Command+V. ClipHistoryModel.swift holds the requests, ClipHistoryViews.swift the views, ClipHistoryKeys.swift the events.

enum ClipPanelMetrics {
    static let width: CGFloat = 450
    static let maxHeight: CGFloat = 640
    static let screenShare: CGFloat = 0.7  // of the visible height
    static let radius: CGFloat = 8
    static let search: CGFloat = 32
    static let footer: CGFloat = 24
    static let listPadding: CGFloat = 4
    static let row: CGFloat = 24
    static let pictureRow: CGFloat = 44
    static let thumbnailHeight: CGFloat = 40
    static let thumbnailWidth: CGFloat = 120
    static let separator: CGFloat = 9  // the hairline between the pinned entries and the history, with its room
    static let previewWidth: CGFloat = 360
    static let previewGap: CGFloat = 4
    static let margin: CGFloat = 4  // from the visible frame of the screen
    static let previewDelay: TimeInterval = 1.5
    static let searchDelay: TimeInterval = 0.2
    static let deletedMessage: TimeInterval = 5
    static let errorMessage: TimeInterval = 3
    static let pasteDelay: TimeInterval = 0.12  // the app in front has the keyboard again before Command+V
    static let wait = 10  // seconds T-Agent holds GET /history/changes
    static let pageSize = 100
    static let pageMaximum = 200
}

struct ClipRow: Equatable {
    var id: String
    var kind: String  // text or image
    var text: String
    var truncated: Bool
    var tail: String
    var snippet: String
    var pin: String  // a letter, or ""
    var pinnedAt: Double
    var createdAt: Double  // ms
    var size: Int
    var mime: String
    var device: String
    var image: String?  // the picture's file on this Mac

    var isPicture: Bool { kind == "image" }
}

struct ClipListAnswer: Equatable {
    var enabled: Bool
    var share: Bool
    var seq: Int
    var current: String?
    var pins: [ClipRow]
    var entries: [ClipRow]
    var more: Bool
    var total: Int
}

func decodeClipRow(_ value: Any?) -> ClipRow? {
    guard let object = value as? [String: Any], let id = object["id"] as? String, !id.isEmpty, let kind = object["kind"] as? String else { return nil }
    return ClipRow(id: id, kind: kind, text: object["text"] as? String ?? "", truncated: jsonBool(object["truncated"]) ?? false,
                   tail: object["tail"] as? String ?? "", snippet: object["snippet"] as? String ?? "", pin: (object["pin"] as? String ?? "").lowercased(),
                   pinnedAt: looseNumber(object["pinned_at"]) ?? 0, createdAt: looseNumber(object["created_at"]) ?? 0,
                   size: Int(looseNumber(object["size"]) ?? 0), mime: object["mime"] as? String ?? "", device: (object["device"] as? String ?? "").oneLine,
                   image: object["image"] as? String)
}

/// The answer of GET /history; nil when it is not one.
func decodeClipList(_ data: Data) -> ClipListAnswer? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let enabled = jsonBool(object["enabled"]),
          let pins = object["pins"] as? [Any], let entries = object["entries"] as? [Any] else { return nil }
    return ClipListAnswer(enabled: enabled, share: jsonBool(object["share"]) ?? true, seq: Int(looseNumber(object["seq"]) ?? 0),
                          current: object["current"] as? String, pins: pins.compactMap(decodeClipRow), entries: entries.compactMap(decodeClipRow),
                          more: jsonBool(object["more"]) ?? false, total: Int(looseNumber(object["total"]) ?? 0))
}

// MARK: Which rows are shown

/// Whether a text entry holds `query` (any case); a picture never does. The same rule as the server's, on what is loaded.
func clipMatches(_ row: ClipRow, _ query: String) -> Bool {
    !row.isPicture && (row.text.range(of: query, options: .caseInsensitive) != nil || row.tail.range(of: query, options: .caseInsensitive) != nil)
}

/// The loaded rows that match; used until (or instead of) the server's answer.
func clipFiltered(_ list: ClipListAnswer, _ query: String) -> ClipListAnswer {
    guard !query.isEmpty else { return list }
    var out = list
    out.pins = list.pins.filter { clipMatches($0, query) }
    out.entries = list.entries.filter { clipMatches($0, query) }
    return out
}

/// The loaded rows do not say everything about a search: the history goes on, or a row has only the start and the end of its text.
func clipNeedsServerSearch(_ list: ClipListAnswer) -> Bool {
    list.more || list.pins.contains { $0.truncated } || list.entries.contains { $0.truncated }
}

/// The hint at the right of a row: a pinned row its letter, else the first nine of the history as shown.
func clipHint(_ row: ClipRow, historyIndex: Int?) -> String {
    if !row.pin.isEmpty { return "\u{2318}" + row.pin.uppercased() }
    if let index = historyIndex, index < 9 { return "\u{2318}" + String(index + 1) }
    return ""
}

// MARK: The text of a row

struct ClipGlyph: Equatable {
    var text: String
    var dim = false
    var bold = false
}

let clipEllipsis = ClipGlyph(text: "\u{2026}")

/// The text as one line: leading and trailing spaces as a middle dot, a line break and a tab as their marks, every match of `query` bold.
/// `leading` / `trailing`: whether this piece is the start / the end of the entry (the two parts of a long text are not both).
func clipGlyphs(_ text: String, query: String, leading: Bool = true, trailing: Bool = true) -> [ClipGlyph] {
    let characters = Array(text)
    let lead = leading ? characters.prefix { $0 == " " }.count : 0
    let trail = trailing ? characters.reversed().prefix { $0 == " " }.count : 0
    var bold = Set<Int>()
    if !query.isEmpty {
        var from = text.startIndex
        while let found = text.range(of: query, options: .caseInsensitive, range: from..<text.endIndex), !found.isEmpty {
            let start = text.distance(from: text.startIndex, to: found.lowerBound)
            let length = text.distance(from: found.lowerBound, to: found.upperBound)
            bold.formUnion(start..<(start + max(1, length)))
            from = found.upperBound
        }
    }
    return characters.enumerated().map { index, character in
        var glyph = ClipGlyph(text: String(character), bold: bold.contains(index))
        if character == "\n" || character == "\r\n" || character == "\r" {
            glyph.text = "\u{23CE}"
            glyph.dim = true
        } else if character == "\t" {
            glyph.text = "\u{21E5}"
            glyph.dim = true
        } else if character == " " && (index < lead || index >= characters.count - trail) {
            glyph.text = "\u{00B7}"
            glyph.dim = true
        }
        return glyph
    }
}

/// The glyphs of a row: the start of a long text with its end (the cut in the middle then keeps both), or with a search the piece around a match
/// that lies far in (cut at its start, so that the match shows).
func clipRowGlyphs(_ row: ClipRow, query: String) -> [ClipGlyph] {
    if !query.isEmpty && !row.snippet.isEmpty { return [clipEllipsis] + clipGlyphs(row.snippet, query: query, leading: false, trailing: false) }
    if row.truncated && !row.tail.isEmpty {
        return clipGlyphs(row.text, query: query, trailing: false) + clipGlyphs(row.tail, query: query, leading: false)
    }
    return clipGlyphs(row.text, query: query)
}

/// Cuts in the middle with an ellipsis (Maccy) until `fits`. A match that the middle cut would hide stays in view.
func clipCut(_ glyphs: [ClipGlyph], fits: ([ClipGlyph]) -> Bool) -> [ClipGlyph] {
    if glyphs.count <= 400 && fits(glyphs) { return glyphs }
    let first = glyphs.firstIndex { $0.bold }
    var low = 2
    var high = min(glyphs.count, 400)
    var best = [clipEllipsis]
    while low <= high {
        let n = (low + high) / 2
        let head = (n + 1) / 2
        let tail = n / 2
        var cut = Array(glyphs.prefix(head)) + [clipEllipsis] + Array(glyphs.suffix(tail))
        if let first = first, first >= head, first < glyphs.count - tail {
            let side = n / 4
            let middle = n - 2 * side
            let length = glyphs[first...].prefix { $0.bold }.count
            let before = min(6, max(0, (middle - length) / 2))  // a little of what leads to the match
            let from = max(side, min(first - before, glyphs.count - side - middle))
            cut = Array(glyphs.prefix(side)) + [clipEllipsis] + Array(glyphs[from..<min(glyphs.count, from + middle)]) + [clipEllipsis] + Array(glyphs.suffix(side))
        }
        if fits(cut) {
            best = cut
            low = n + 1
        } else {
            high = n - 1
        }
    }
    return best
}

// MARK: The preview's lines

/// "today 21:40", "yesterday 09:05", else the month and day (and the year when it is another one).
func clipTime(_ ms: Double, now: Date, calendar: Calendar = .current) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    let clock = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    if calendar.isDate(date, inSameDayAs: now) { return L("today") + " " + clock }
    if let before = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: before) { return L("yesterday") + " " + clock }
    let day = "\(parts.month ?? 0)/\(parts.day ?? 0)"
    let year = calendar.component(.year, from: now) == parts.year ? "" : "\(parts.year ?? 0)/"
    return year + day + " " + clock
}

func clipSizeText(_ bytes: Int) -> String {
    if bytes < 1024 { return "\(bytes) B" }
    if bytes < 1024 * 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
    return String(format: "%.1f MB", Double(bytes) / (1024 * 1024))
}

// MARK: Keys

enum ClipEdit: Equatable {
    case selectAll, copy, cut, paste, undo
}

enum ClipKey: Equatable {
    case next, previous, first, last
    case choose(paste: Bool)
    case number(Int, paste: Bool)
    case letter(String, paste: Bool)
    case togglePin, delete, clear, clearSearch, togglePreview, openPage, undo, close
    case edit(ClipEdit)  // the search field's own editing keys (this app has no Edit menu to carry them)
    case pass  // to the field
}

private let clipDigitKeys: [UInt16: Int] = [18: 1, 19: 2, 20: 3, 21: 4, 23: 5, 22: 6, 26: 7, 28: 8, 25: 9,
                                            83: 1, 84: 2, 85: 3, 86: 4, 87: 5, 88: 6, 89: 7, 91: 8, 92: 9]

/// What a key chord means while the panel has the keyboard. `characters` ignores the modifiers. `letters`: the pin letters in the list.
/// While an input method composes, every key is its own.
func clipKeyAction(keyCode: UInt16, characters: String, flags: NSEvent.ModifierFlags, composing: Bool, letters: Set<String>, canUndo: Bool) -> ClipKey {
    if composing { return .pass }
    let mods = flags.intersection([.command, .control, .option, .shift])
    let key = characters.lowercased()
    switch keyCode {
    case 53: return mods.isEmpty ? .close : .pass  // Esc
    case 125: return mods == .command ? .last : (mods.isEmpty ? .next : .pass)
    case 126: return mods == .command ? .first : (mods.isEmpty ? .previous : .pass)
    case 121: return .last  // Page Down
    case 116: return .first  // Page Up
    case 36, 76: return mods.isEmpty ? .choose(paste: false) : (mods == .option ? .choose(paste: true) : .pass)
    case 51, 117: return mods == [.command, .option] ? .clear : (mods == .option ? .delete : .pass)
    default: break
    }
    if mods == .control {
        if key == "n" || key == "j" { return .next }
        if key == "p" || key == "k" { return .previous }
        if key == "u" { return .clearSearch }
        return .pass
    }
    guard mods == .command || mods == .option else { return .pass }
    let option = mods == .option
    if let digit = clipDigitKeys[keyCode] { return .number(digit, paste: option) }
    if option && key == "p" { return .togglePin }
    if !option {
        if key == "y" { return .togglePreview }
        if key == "," { return .openPage }
        if key == "z" { return canUndo ? .undo : .edit(.undo) }
    }
    if letters.contains(key) { return .letter(key, paste: option) }
    if !option {
        if key == "a" { return .edit(.selectAll) }
        if key == "c" { return .edit(.copy) }
        if key == "x" { return .edit(.cut) }
        if key == "v" { return .edit(.paste) }
    }
    return .pass
}

enum ClipConfirmKey: Equatable {
    case cancel, activate, switchFocus, swallow
}

/// While "Clear the history?" shows.
func clipConfirmKey(keyCode: UInt16) -> ClipConfirmKey {
    switch keyCode {
    case 53: return .cancel
    case 36, 76, 49: return .activate
    case 48, 123, 124: return .switchFocus
    default: return .swallow
    }
}

/// The row the highlight moves to; no wrap.
func clipMove(_ index: Int, _ count: Int, _ key: ClipKey) -> Int {
    guard count > 0 else { return 0 }
    switch key {
    case .next: return min(count - 1, index + 1)
    case .previous: return max(0, index - 1)
    case .first: return 0
    case .last: return count - 1
    default: return min(max(0, index), count - 1)
    }
}

/// Hold and cycle: Shift+Command+V opened the panel with the modifiers still held.
struct ClipHold: Equatable {
    var holding = false
    var moved = false

    /// Another press of V while holding: the highlight moves one row down, wrapping.
    mutating func pressed(_ index: Int, _ count: Int) -> Int {
        moved = true
        return count == 0 ? 0 : (index + 1) % count
    }

    /// The modifiers were let go: true when the highlighted row is to be copied.
    mutating func released() -> Bool {
        let copy = holding && moved
        holding = false
        moved = false
        return copy
    }
}

/// The hold goes on while Shift or Command is still down.
func clipModifiersHeld(_ flags: NSEvent.ModifierFlags) -> Bool { !flags.intersection([.shift, .command]).isEmpty }

// MARK: Places

func clipPanelMaxHeight(_ visible: NSRect) -> CGFloat {
    min(ClipPanelMetrics.maxHeight, floor(visible.height * ClipPanelMetrics.screenShare))
}

/// The top left corner at `anchor` (the pointer), moved as needed to stay inside the visible frame.
func clipPanelFrame(anchor: NSPoint, size: NSSize, visible: NSRect) -> NSRect {
    let margin = ClipPanelMetrics.margin
    let x = max(visible.minX + margin, min(anchor.x, visible.maxX - size.width - margin))
    let y = max(visible.minY + margin, min(anchor.y - size.height, visible.maxY - size.height - margin))
    return NSRect(x: x, y: y, width: size.width, height: size.height)
}

/// The preview beside the panel: to the right, to the left when there is no room there, top level with the panel, inside the visible frame.
func clipPreviewFrame(panel: NSRect, size: NSSize, visible: NSRect) -> NSRect {
    let margin = ClipPanelMetrics.margin
    let gap = ClipPanelMetrics.previewGap
    let right = panel.maxX + gap
    let left = panel.minX - gap - size.width
    var x = right
    if right + size.width > visible.maxX - margin {
        x = left >= visible.minX + margin ? left : (visible.maxX - panel.maxX >= panel.minX - visible.minX ? visible.maxX - size.width - margin : visible.minX + margin)
    }
    let y = max(visible.minY + margin, min(panel.maxY - size.height, visible.maxY - size.height - margin))
    return NSRect(x: x, y: y, width: size.width, height: size.height)
}
