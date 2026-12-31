import CoreGraphics
import Foundation

/// The label under the text cursor that says the input language ("The mode under the cursor" in docs/design/input.md): whether
/// there is a field to show it in, where it stands and how often to look again. No window, no client and no clock here: the
/// caller says what happened and when.
public struct ModeLabelRules {
    /// The label stays this long after a field is left, so that moving between fields does not blink.
    public static let leaveDelay: TimeInterval = 0.15
    /// An app places its cursor a moment after it says a field is active.
    public static let settle: TimeInterval = 0.08
    /// How long after a key, a click or a scroll the cursor is asked for again: the app has to act on it first.
    public static let follow: TimeInterval = 0.05
    public static let busyInterval: TimeInterval = 0.2
    public static let idleInterval: TimeInterval = 1
    /// Without input for this long, the looking slows down.
    public static let idleAfter: TimeInterval = 10
    /// The last cursor position stays this long after the app last gave it, so that one failed query does not blink.
    public static let keep: TimeInterval = 0.3

    private var field: Int?
    private var leftAt: TimeInterval?
    private var lastInput: TimeInterval = 0
    private var lastCursor: (line: CGRect, at: TimeInterval)?
    /// The last answer was a failed one and the label stands on the kept position.
    private var holding = false

    public init() {}

    /// There is a field, or one was left a moment ago.
    public var active: Bool { field != nil }
    /// The field was left and the label is about to go: it does not move any more.
    public var leaving: Bool { leftAt != nil }

    /// The field was activated, or an event of it arrived. True when this is a field not seen until now.
    @discardableResult
    public mutating func used(field id: Int, at now: TimeInterval) -> Bool {
        lastInput = now
        guard field != id || leftAt != nil else { return false }
        field = id
        leftAt = nil
        forget()
        return true
    }

    /// A late leave of a field that another one has replaced changes nothing.
    public mutating func left(field id: Int, at now: TimeInterval) {
        if field == id && leftAt == nil { leftAt = now }
    }

    /// Another input source is selected, or the field is gone.
    public mutating func end() {
        field = nil
        leftAt = nil
        forget()
    }

    /// Ends a left field once its delay has passed.
    public mutating func expire(at now: TimeInterval) {
        if let leftAt, now - leftAt >= Self.leaveDelay - 0.001 { end() }
    }

    /// A click may have left the text field: the position from before it is not used again.
    public mutating func clicked(at now: TimeInterval) {
        lastInput = now
        forget()
    }

    public mutating func scrolled(at now: TimeInterval) { lastInput = now }

    /// Never in a secure field, never over what is being composed (the candidate window included) or voice input.
    public func visible(secure: Bool, composing: Bool, voice: Bool) -> Bool {
        active && !secure && !composing && !voice
    }

    /// The rectangle of the cursor's line; nil shows nothing. Asks the sources in turn, stopping at the first usable one. When
    /// none answers, the last position of this field stays for `keep`, unless there was a click since or the field has no
    /// insertion point (no text field, though the session is active).
    public mutating func anchor(_ sources: [() -> CGRect], hasInsertionPoint: () -> Bool, screens: [CGRect],
                                at now: TimeInterval) -> CGRect? {
        for source in sources {
            let line = source()
            if Self.usable(line: line, screens: screens) {
                lastCursor = (line, now)
                holding = false
                return line
            }
        }
        guard hasInsertionPoint(), let last = lastCursor, now - last.at <= Self.keep else {
            forget()
            return nil
        }
        holding = true
        return last.line
    }

    private mutating func forget() {
        lastCursor = nil
        holding = false
    }

    /// How long until the next look.
    public func interval(at now: TimeInterval) -> TimeInterval {
        if let leftAt { return max(0, leftAt + Self.leaveDelay - now) }
        let interval = now - lastInput < Self.idleAfter ? Self.busyInterval : Self.idleInterval
        // A kept position is looked at again as soon as it runs out.
        guard holding, let lastCursor else { return interval }
        return min(interval, max(0, lastCursor.at + Self.keep - now) + 0.001)
    }

    /// Whether the rectangle an app gave for its cursor line can be trusted: apps that do not know answer with zeros or with a
    /// point away from every screen.
    public static func usable(line: CGRect, screens: [CGRect]) -> Bool {
        let values = [line.origin.x, line.origin.y, line.size.width, line.size.height]
        guard values.allSatisfy(\.isFinite), line.height > 0, line.height <= 200, line.width >= 0, line.origin != .zero else { return false }
        let point = CGPoint(x: line.minX, y: line.midY)
        return screens.contains { $0.insetBy(dx: -1, dy: -1).contains(point) }
    }
}
