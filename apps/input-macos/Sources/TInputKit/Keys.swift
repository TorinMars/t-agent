/// Modifier keys held with an event.
public struct Modifiers: OptionSet, Equatable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let shift = Modifiers(rawValue: 1 << 0)
    public static let control = Modifiers(rawValue: 1 << 1)
    public static let option = Modifiers(rawValue: 1 << 2)
    public static let command = Modifiers(rawValue: 1 << 3)
    public static let capsLock = Modifiers(rawValue: 1 << 4)
}

/// A key press, or a change of the held modifiers, as macOS reports it.
public struct KeyInput {
    public enum Kind { case keyDown, flagsChanged }
    public let kind: Kind
    public let keyCode: Int
    /// What the key types with the modifiers, and without Control and Option.
    public let characters: String
    public let plainCharacters: String
    public let modifiers: Modifiers
    /// Seconds, from any fixed point.
    public let time: Double

    public init(kind: Kind, keyCode: Int, characters: String = "", plainCharacters: String? = nil,
                modifiers: Modifiers = [], time: Double = 0) {
        self.kind = kind
        self.keyCode = keyCode
        self.characters = characters
        self.plainCharacters = plainCharacters ?? characters
        self.modifiers = modifiers
        self.time = time
    }
}

/// macOS keys as librime expects them (X11 keysyms and Rime's modifier mask).
public enum RimeKey {
    public static let shiftMask: Int32 = 1 << 0
    public static let lockMask: Int32 = 1 << 1
    public static let controlMask: Int32 = 1 << 2
    public static let altMask: Int32 = 1 << 3

    private static let special: [Int: Int32] = [
        36: 0xff0d, 48: 0xff09, 49: 0x20, 51: 0xff08, 53: 0xff1b, 117: 0xffff,
        123: 0xff51, 124: 0xff53, 125: 0xff54, 126: 0xff52,
        115: 0xff50, 119: 0xff57, 116: 0xff55, 121: 0xff56,
        // Keypad: rime-ice maps these to the main keys while composing.
        82: 0xffb0, 83: 0xffb1, 84: 0xffb2, 85: 0xffb3, 86: 0xffb4, 87: 0xffb5, 88: 0xffb6, 89: 0xffb7,
        91: 0xffb8, 92: 0xffb9, 65: 0xffae, 67: 0xffaa, 69: 0xffab, 75: 0xffaf, 78: 0xffad, 76: 0xff8d,
    ]

    /// Nil for a key the engine has no use for.
    public static func keysym(for input: KeyInput) -> Int32? {
        if let key = special[input.keyCode] { return key }
        let held = input.modifiers.intersection([.control, .option])
        let text = held.isEmpty ? input.characters : input.plainCharacters
        guard let scalar = text.unicodeScalars.first, text.unicodeScalars.count == 1,
              (0x20...0x7e).contains(scalar.value) else { return nil }
        return Int32(scalar.value)
    }

    public static func mask(for modifiers: Modifiers) -> Int32 {
        var mask: Int32 = 0
        if modifiers.contains(.shift) { mask |= shiftMask }
        if modifiers.contains(.capsLock) { mask |= lockMask }
        if modifiers.contains(.control) { mask |= controlMask }
        if modifiers.contains(.option) { mask |= altMask }
        return mask
    }
}
