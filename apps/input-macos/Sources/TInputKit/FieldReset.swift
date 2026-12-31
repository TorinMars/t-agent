import Foundation

/// When a text field is entered, the mode goes back to English (the owner's decision, 2026-12-31): on a switch of app
/// or field, not when an app leaves a field and enters it again at once. No clock here: the caller says when.
public struct FieldReset {
    /// The same field entered again sooner than this after it was left keeps the mode, so that Chinese does not drop
    /// out while typing.
    public static let bounce: TimeInterval = 0.5

    private var field: Int?
    private var leftAt: TimeInterval?

    public init() {}

    /// The field was activated. True when the mode has to become English.
    public mutating func activated(field id: Int, at now: TimeInterval) -> Bool {
        defer {
            field = id
            leftAt = nil
        }
        // Another field, also one activated before the old one is left.
        guard field == id else { return true }
        // Activated again without a leave: nothing happened in between.
        guard let leftAt else { return false }
        return now - leftAt >= Self.bounce
    }

    /// A late leave of a field that another one has replaced changes nothing.
    public mutating func left(field id: Int, at now: TimeInterval) {
        if field == id && leftAt == nil { leftAt = now }
    }
}
