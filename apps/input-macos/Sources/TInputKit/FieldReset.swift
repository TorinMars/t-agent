import Foundation

/// When a text field is entered, the mode goes back to English (the owner's decision, 2026-12-31): on a switch of app
/// or field, not when an app leaves a field and enters it again at once. No clock here: the caller says when.
public struct FieldReset {
    /// The same field entered again sooner than this after it was left keeps the mode, so that Chinese does not drop
    /// out while typing.
    public static let bounce: TimeInterval = 0.5

    private var field: Int?
    private var leftAt: TimeInterval?
    /// A mode was chosen while no field was active: the next activation keeps it.
    private var held = false

    public init() {}

    /// A mode was chosen in a menu or by a click on the menu bar icon. With a field active nothing changes: the next
    /// switch of app or field resets the mode as before.
    public mutating func chosen() {
        if field == nil || leftAt != nil { held = true }
    }

    /// The field was activated. True when the mode has to become English.
    public mutating func activated(field id: Int, at now: TimeInterval) -> Bool {
        defer {
            field = id
            leftAt = nil
            held = false
        }
        if held { return false }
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
