/// One candidate of the current page.
public struct Candidate: Equatable {
    public let text: String
    public let comment: String

    public init(text: String, comment: String = "") {
        self.text = text
        self.comment = comment
    }
}

/// What the engine is composing: the text shown at the cursor and the page of candidates.
public struct Composition: Equatable {
    public let preedit: String
    /// Cursor position in `preedit`, in UTF-16 units (what AppKit counts).
    public let cursor: Int
    public let candidates: [Candidate]
    public let highlighted: Int
    public let page: Int
    public let isLastPage: Bool

    public init(preedit: String, cursor: Int, candidates: [Candidate], highlighted: Int = 0, page: Int = 0, isLastPage: Bool = true) {
        self.preedit = preedit
        self.cursor = cursor
        self.candidates = candidates
        self.highlighted = highlighted
        self.page = page
        self.isLastPage = isLastPage
    }
}

/// One engine session, that is one text field.
public protocol InputEngine: AnyObject {
    /// False until the dictionaries are compiled: keys then type plain Latin letters.
    var isReady: Bool { get }
    /// Whether the engine used the key. `key` is an X11 keysym, `mask` Rime's modifier mask.
    func processKey(_ key: Int32, mask: Int32) -> Bool
    /// Text the engine finished since the last call.
    func takeCommit() -> String?
    func composition() -> Composition?
    /// The letters typed so far, before any conversion.
    var rawInput: String { get }
    func clear()
    func selectCandidate(at index: Int)
    func changePage(backward: Bool)
}
