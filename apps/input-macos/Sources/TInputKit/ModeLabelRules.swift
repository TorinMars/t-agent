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

    public enum Anchor: Equatable {
        /// The rectangle of the cursor's line.
        case cursor(CGRect)
        /// The app gives no usable rectangle and the person typed here: the mouse pointer, as it was when the field became
        /// active or was last clicked.
        case pointer(CGPoint)
    }

    private var field: Int?
    private var leftAt: TimeInterval?
    private var lastInput: TimeInterval = 0
    private var lastCursor: CGRect?
    private var pointer = CGPoint.zero
    /// The person typed in the field since it became active and since the last click.
    private var typed = false

    public init() {}

    /// There is a field, or one was left a moment ago.
    public var active: Bool { field != nil }
    /// The field was left and the label is about to go: it does not move any more.
    public var leaving: Bool { leftAt != nil }

    /// The field was activated, or an event of it arrived. True when this is a field not seen until now.
    @discardableResult
    public mutating func used(field id: Int, pointer: CGPoint, at now: TimeInterval) -> Bool {
        lastInput = now
        guard field != id || leftAt != nil else { return false }
        field = id
        leftAt = nil
        lastCursor = nil
        typed = false
        self.pointer = pointer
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
        lastCursor = nil
    }

    /// Ends a left field once its delay has passed.
    public mutating func expire(at now: TimeInterval) {
        if let leftAt, now - leftAt >= Self.leaveDelay - 0.001 { end() }
    }

    public mutating func clicked(pointer: CGPoint, at now: TimeInterval) {
        lastInput = now
        self.pointer = pointer
        typed = false
    }

    /// An event of the field that the controller got, after `used`. Typing is a key down without Command or Control, or a
    /// Shift tap that switched the mode; only then may the label stand at the pointer.
    public mutating func received(_ input: KeyInput, switchedMode: Bool) {
        let key = input.kind == .keyDown && input.modifiers.isDisjoint(with: [.command, .control])
        if key || switchedMode { typed = true }
    }

    public mutating func scrolled(at now: TimeInterval) { lastInput = now }

    /// Never in a secure field, never over what is being composed (the candidate window included) or voice input.
    public func visible(secure: Bool, composing: Bool, voice: Bool) -> Bool {
        active && !secure && !composing && !voice
    }

    /// Where the label stands; nil shows nothing. Asks the sources in turn, stopping at the first usable rectangle. When none
    /// answers, a field without an insertion point (no text field, though the session is active) gets nothing and its cursor
    /// position is forgotten. Otherwise the last cursor position of this field stays; a field that never gave one gets the
    /// label at the pointer, only after typing.
    public mutating func anchor(_ sources: [() -> CGRect], hasInsertionPoint: () -> Bool, screens: [CGRect]) -> Anchor? {
        for source in sources {
            let line = source()
            if Self.usable(line: line, screens: screens) {
                lastCursor = line
                return .cursor(line)
            }
        }
        guard hasInsertionPoint() else {
            lastCursor = nil
            return nil
        }
        if let lastCursor { return .cursor(lastCursor) }
        return typed ? .pointer(pointer) : nil
    }

    /// How long until the next look.
    public func interval(at now: TimeInterval) -> TimeInterval {
        if let leftAt { return max(0, leftAt + Self.leaveDelay - now) }
        return now - lastInput < Self.idleAfter ? Self.busyInterval : Self.idleInterval
    }

    /// Whether the rectangle an app gave for its cursor line can be trusted: apps that do not know answer with zeros or with a
    /// point away from every screen.
    public static func usable(line: CGRect, screens: [CGRect]) -> Bool {
        let values = [line.origin.x, line.origin.y, line.size.width, line.size.height]
        guard values.allSatisfy(\.isFinite), line.height > 0, line.height <= 200, line.width >= 0, line.origin != .zero else { return false }
        let point = CGPoint(x: line.minX, y: line.midY)
        return screens.contains { $0.insetBy(dx: -1, dy: -1).contains(point) }
    }

    /// Below and to the right of the pointer, clear of its arrow; above it where there is no room, and never off the side of
    /// the screen. Screen coordinates, y upwards.
    public static func beside(pointer: CGPoint, size: CGSize, within screen: CGRect?) -> CGPoint {
        var origin = CGPoint(x: pointer.x + 14, y: pointer.y - 18 - size.height)
        guard let screen else { return origin }
        if origin.y < screen.minY { origin.y = pointer.y + 8 }
        origin.x = max(screen.minX, min(origin.x, screen.maxX - size.width))
        return origin
    }
}
