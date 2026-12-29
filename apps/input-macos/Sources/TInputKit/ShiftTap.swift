/// Tells a tap of Shift (down and up with nothing in between) from Shift used with another key.
public struct ShiftTap {
    public static let longest = 0.5
    private static let shiftKeys: Set<Int> = [56, 60]
    private var armed: (keyCode: Int, time: Double)?

    public init() {}

    /// Any other key, or a mouse click, means Shift was not tapped alone.
    public mutating func cancel() { armed = nil }

    /// Whether this modifier change completes a tap.
    public mutating func flagsChanged(_ input: KeyInput) -> Bool {
        guard Self.shiftKeys.contains(input.keyCode) else {
            // Caps Lock and the others break a tap.
            armed = nil
            return false
        }
        let others = input.modifiers.subtracting([.shift, .capsLock])
        if input.modifiers.contains(.shift) {
            // Pressed. The second Shift while one is held is not a tap.
            armed = armed == nil && others.isEmpty ? (input.keyCode, input.time) : nil
            return false
        }
        defer { armed = nil }
        guard let down = armed, down.keyCode == input.keyCode, others.isEmpty else { return false }
        return input.time - down.time <= Self.longest
    }
}
