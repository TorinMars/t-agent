import Foundation

// The rules of holding the voice key ("Voice input" in docs/design/input.md): no window, no microphone, no network.

/// Holding right Option: what an event means for voice input.
public struct VoiceKey {
    public static let keyCode = 61
    public static let escape = 53
    /// How long the key must be held before recording starts, so that right Option used with another key never records.
    public static let holdDelay = 0.3

    public enum State: Equatable {
        case idle
        /// Held, not yet long enough.
        case armed
        case recording
        /// Released; the last words are on their way.
        case waiting
    }

    public enum Action: Equatable {
        case none
        /// Start the hold timer.
        case arm
        case disarm
        case release
        case cancel
        /// Insert what has arrived now, then let the key through.
        case commitNow
    }

    public private(set) var state = State.idle
    /// Left Option is held: a change of right Option that still shows Option is then not a repeat of its press.
    private var leftHeld = false

    public init() {}

    public mutating func flagsChanged(keyCode: Int, modifiers: Modifiers) -> Action {
        let others = modifiers.subtracting([.option, .capsLock])
        if !modifiers.contains(.option) { leftHeld = false } else if keyCode == 58, state == .idle { leftHeld = true }
        if keyCode == Self.keyCode {
            switch state {
            case .idle where modifiers.contains(.option) && others.isEmpty && !leftHeld:
                state = .armed
                return .arm
            case .armed:
                // Some applications deliver the press twice.
                if modifiers.contains(.option), others.isEmpty { return .none }
                state = .idle
                return .disarm
            case .recording:
                state = .waiting
                return .release
            default:
                return .none
            }
        }
        // Another modifier joins: right Option was meant as a modifier.
        if keyCode == 57 { return .none }
        switch state {
        case .armed:
            state = .idle
            return .disarm
        case .recording:
            state = .idle
            return .cancel
        default:
            return .none
        }
    }

    /// The hold timer ran out. True when recording starts.
    public mutating func held() -> Bool {
        guard state == .armed else { return false }
        state = .recording
        return true
    }

    /// Asked again after a call into the app, which lets key events through. False when recording must not start; a release
    /// that came before there was anything to release ends here.
    public mutating func stillRecording() -> Bool {
        if state == .waiting { state = .idle }
        return state == .recording
    }

    /// A key press, and whether it is used up.
    public mutating func keyDown(keyCode: Int) -> (action: Action, handled: Bool) {
        let escape = keyCode == Self.escape
        switch state {
        case .idle:
            return (.none, false)
        case .armed:
            state = .idle
            return (.disarm, false)
        case .recording:
            state = .idle
            return (.cancel, escape)
        case .waiting:
            state = .idle
            return escape ? (.cancel, true) : (.commitNow, false)
        }
    }

    public mutating func reset() { state = .idle }
}

/// The words of one recording.
public struct VoiceText {
    private var committed = ""
    private var partial = ""

    public init() {}

    public var text: String { committed + partial }

    public mutating func result(_ words: String, final: Bool) {
        if final {
            committed += words
            partial = ""
        } else {
            partial = words
        }
    }
}

/// Why voice input cannot work.
public enum VoiceProblem: Equatable {
    case password
    case noPermission
    case microphone
    /// No T-Agent on this Mac wrote its access file.
    case notConnected
    /// It does not answer.
    case offline
    /// It does not know the request: too old, or restarted since the file was read.
    case unavailable
    case notConfigured(String)
    case engine(String)
    case speech(SpeechFailure)
}

public enum TokenAnswer: Equatable {
    case config(SpeechConfig)
    case problem(VoiceProblem)

    /// `status` is the HTTP status, 0 for no answer.
    public static func of(status: Int, body: Data?) -> TokenAnswer {
        let json = body.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
        let error = String((json?["error"] as? String ?? "").prefix(200))
        switch status {
        case 0: return .problem(.offline)
        case 404: return .problem(.unavailable)
        case 409: return .problem(.notConfigured(error))
        case 200:
            guard let json else { return .problem(.engine("")) }
            let config = SpeechConfig(json: json)
            // Only a secure WebSocket, and never a token-less Bailian one.
            guard config.url.hasPrefix("wss://"), config.isTencent || !config.token.isEmpty else { return .problem(.engine("")) }
            return .config(config)
        default: return .problem(.engine(error))
        }
    }
}

/// What the engine of this Mac wrote for its input method (services/input-local.js).
public struct EngineAccess: Equatable {
    public let port: Int
    public let token: String

    public init?(data: Data) {
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let port = json["port"] as? Int, (1...65535).contains(port),
              let token = json["token"] as? String, !token.isEmpty else { return nil }
        self.port = port
        self.token = token
    }

    public static func file(environment: [String: String], home: URL) -> URL {
        let folder = ["T_INPUT_HOME", "TAGENT_HOME"].lazy.compactMap { environment[$0] }.first { !$0.isEmpty }
        let root = folder.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? home.appendingPathComponent(".tagent")
        return root.appendingPathComponent("input-speech.json")
    }
}
