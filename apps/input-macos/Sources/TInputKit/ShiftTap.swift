/// Tells a tap of Shift (down and up with nothing in between) from Shift used with another key.
public struct ShiftTap {
    public static let longest = 0.5
    private static let shiftKeys: Set<Int> = [56, 60]
    private var armed: (keyCode: Int, time: Double)?
    /// The last press that armed a tap. Some applications (Chromium ones, as far as we know) deliver
    /// each modifier change twice; a press with the same key and time is that same press again.
    private var last: (keyCode: Int, time: Double)?
    /// Both Shift keys were down; no tap until no Shift is held.
    private var both = false

    public init() {}

    /// Any other key, or a mouse click, means Shift was not tapped alone.
    public mutating func cancel() { armed = nil }

    /// Whether this modifier change completes a tap.
    public mutating func flagsChanged(_ input: KeyInput) -> Bool {
        if !input.modifiers.contains(.shift) { both = false }
        guard Self.shiftKeys.contains(input.keyCode) else {
            // Caps Lock and the others break a tap.
            armed = nil
            return false
        }
        let others = input.modifiers.subtracting([.shift, .capsLock])
        if input.modifiers.contains(.shift) {
            if let down = armed {
                // The same key again is a repeated event: the first press stands.
                if down.keyCode != input.keyCode { both = true }
                if down.keyCode != input.keyCode || !others.isEmpty { armed = nil }
            } else if !both, others.isEmpty, last?.keyCode != input.keyCode || last?.time != input.time {
                armed = (input.keyCode, input.time)
                last = armed
            }
            return false
        }
        defer { armed = nil }
        guard let down = armed, down.keyCode == input.keyCode, others.isEmpty else { return false }
        return input.time - down.time <= Self.longest
    }
}
