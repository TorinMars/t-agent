import CoreGraphics
import Foundation

/// What the app said about its cursor: the line's rectangle, nil when no source gave a usable one, and whether the field has
/// an insertion point.
public struct ModeLabelAnswer: Equatable {
    public let line: CGRect?
    public let hasInsertionPoint: Bool

    /// Asks the sources in turn, stopping at the first usable one. It reads and holds no state: the sources are calls into the
    /// app, which run the run loop, so the label's own events arrive while one of them waits.
    public static func ask(_ sources: [() -> CGRect], hasInsertionPoint: () -> Bool, screens: [CGRect]) -> ModeLabelAnswer {
        for source in sources {
            let line = source()
            if ModeLabelRules.usable(line: line, screens: screens) { return ModeLabelAnswer(line: line, hasInsertionPoint: true) }
        }
        return ModeLabelAnswer(line: nil, hasInsertionPoint: hasInsertionPoint())
    }
}

/// What a look at the app's cursor means for the label.
public enum ModeLabelPlacement: Equatable {
    case show(CGRect)
    case hide
    /// The state changed while the app was asked: the label is neither shown nor moved from this answer.
    case stale
    /// Another look is asking the app, or there is nothing to ask for.
    case skipped
}

/// One look: ask the app with no access to the rules held, then hand them the plain answer. `rules` may be used and changed
/// while `look` waits for the app.
public final class ModeLabelLook {
    public var rules = ModeLabelRules()

    public init() {}

    /// `allowed` and `now` are read after the app has answered.
    public func look(_ sources: [() -> CGRect], hasInsertionPoint: () -> Bool, screens: [CGRect],
                     allowed: () -> Bool, now: () -> TimeInterval) -> ModeLabelPlacement {
        guard let ticket = rules.beginLook() else { return .skipped }
        let answer = ModeLabelAnswer.ask(sources, hasInsertionPoint: hasInsertionPoint, screens: screens)
        // Read first: neither may run while the rules are being changed.
        let visible = allowed()
        let time = now()
        return rules.endLook(ticket, answer, allowed: visible, at: time)
    }
}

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
    /// Counts what makes an answer asked before it worthless: another field, a leave, the end, a click.
    private var generation = 0
    /// A look is asking the app.
    private var asking = false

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
        generation += 1
        forget()
        return true
    }

    /// A late leave of a field that another one has replaced changes nothing.
    public mutating func left(field id: Int, at now: TimeInterval) {
        guard field == id, leftAt == nil else { return }
        leftAt = now
        generation += 1
    }

    /// Another input source is selected, or the field is gone.
    public mutating func end() {
        field = nil
        leftAt = nil
        generation += 1
        forget()
    }

    /// Ends a left field once its delay has passed.
    public mutating func expire(at now: TimeInterval) {
        if let leftAt, now - leftAt >= Self.leaveDelay - 0.001 { end() }
    }

    /// A click may have left the text field: the position from before it is not used again.
    public mutating func clicked(at now: TimeInterval) {
        lastInput = now
        generation += 1
        forget()
    }

    public mutating func scrolled(at now: TimeInterval) { lastInput = now }

    /// Never in a secure field, never over what is being composed (the candidate window included) or voice input.
    public func visible(secure: Bool, composing: Bool, voice: Bool) -> Bool {
        active && !secure && !composing && !voice
    }

    /// Before the app is asked: a ticket for the answer, or nil while another look is asking, without a field or once it is
    /// left. Every ticket goes back with `endLook`.
    public mutating func beginLook() -> Int? {
        guard !asking, active, !leaving else { return nil }
        asking = true
        return generation
    }

    /// The app answered. When no source gave a usable rectangle, the last position of this field stays for `keep`, unless
    /// there was a click since or the field has no insertion point (no text field, though the session is active). An answer to
    /// an old ticket, or one that came when the label may not show, changes nothing.
    public mutating func endLook(_ ticket: Int, _ answer: ModeLabelAnswer, allowed: Bool, at now: TimeInterval) -> ModeLabelPlacement {
        asking = false
        guard ticket == generation, allowed else { return .stale }
        if let line = answer.line {
            lastCursor = (line, now)
            holding = false
            return .show(line)
        }
        guard answer.hasInsertionPoint, let last = lastCursor, now - last.at <= Self.keep else {
            forget()
            return .hide
        }
        holding = true
        return .show(last.line)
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
