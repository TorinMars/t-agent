import CoreGraphics
import Foundation

/// When the small Chinese or English mark under the text cursor is shown ("The mode under the cursor" in docs/design/input.md).
/// No window and no client here: the caller says what happened and when, and reads what to do.
public struct ModeBubbleRules {
    /// A field of an app that was left, or shown a mark, less than this ago gets no new one: some apps leave and re-enter a field often.
    public static let quiet: TimeInterval = 2
    /// How long the mark stays.
    public static let shownFor: TimeInterval = 1.2
    /// The mark waits this long after a field is left, so that leaving and coming back at once does not make it blink.
    public static let leaveDelay: TimeInterval = 0.15

    public enum Activation: Equatable {
        /// Show the mark in this field.
        case show
        /// The same app is back at once: what is on screen, or on its way, stays.
        case keep
    }

    private var field: (id: Int, app: String)?
    /// Per app, the last time its mark was shown or its field was left.
    private var recent: [String: TimeInterval] = [:]

    public init() {}

    /// A field is being typed in.
    public var hasField: Bool { field != nil }

    public mutating func activated(field id: Int, app: String, at now: TimeInterval) -> Activation {
        let again = field?.app == app
        field = (id, app)
        recent = recent.filter { now - $0.value < Self.quiet }
        if again || recent[app] != nil { return .keep }
        recent[app] = now
        return .show
    }

    /// True when the mark is to go. A late leave of a field that another one has replaced changes nothing.
    public mutating func deactivated(field id: Int, at now: TimeInterval) -> Bool {
        guard let field, field.id == id else { return false }
        recent[field.app] = now
        self.field = nil
        return true
    }

    /// The person switched the mode: always worth a mark, in the field typed in.
    public mutating func modeChanged(at now: TimeInterval) -> Bool {
        guard let field else { return false }
        recent[field.app] = now
        return true
    }

    /// Never in a secure field, never over what is being composed (the candidate window included) or voice input.
    public static func allowed(secure: Bool, composing: Bool, voice: Bool) -> Bool {
        !secure && !composing && !voice
    }

    /// Whether the rectangle an app gave for its cursor line can be trusted: apps that do not know answer with zeros or with a
    /// point away from every screen. Then nothing is shown.
    public static func usable(line: CGRect, screens: [CGRect]) -> Bool {
        let values = [line.origin.x, line.origin.y, line.size.width, line.size.height]
        guard values.allSatisfy(\.isFinite), line.height > 0, line.height <= 200, line.width >= 0, line.origin != .zero else { return false }
        let point = CGPoint(x: line.minX, y: line.midY)
        return screens.contains { $0.insetBy(dx: -1, dy: -1).contains(point) }
    }
}
