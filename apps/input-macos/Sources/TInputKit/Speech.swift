import Foundation

// The protocol of the two speech providers, as public/js/voice-input.js speaks it: the recorded exchanges of test-support/speech-protocol.json are
// replayed by the page, the Android keyboard and here. Not thread safe: every call comes from one queue.

/// What a token answer gives: the address (and token) of one connection to the provider, and the voice settings that travel in the protocol.
public struct SpeechConfig: Equatable {
    public var provider = "bailian"
    public var url = ""
    public var token = ""
    public var model = ""
    public var language = ""
    public var noiseThreshold: Double?
    public var vocabularyId = ""
    public var hotwords = ""

    /// From a JSON object; missing fields stay empty.
    public init(json: [String: Any]) {
        func text(_ key: String) -> String { json[key] as? String ?? "" }
        provider = json["provider"] as? String ?? "bailian"
        url = text("url")
        token = text("token")
        model = text("model")
        language = text("language")
        noiseThreshold = (json["noiseThreshold"] as? NSNumber)?.doubleValue
        vocabularyId = text("vocabularyId")
        hotwords = text("hotwords")
    }

    public var isTencent: Bool { provider == "tencent" }

    /// The address to open: Tencent's is signed already; Bailian takes the token as a query parameter.
    public var address: String { isTencent ? url : url + "?api_key=" + Self.encodeComponent(token) }

    /// JavaScript's encodeURIComponent.
    private static func encodeComponent(_ text: String) -> String {
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
        return text.addingPercentEncoding(withAllowedCharacters: plain) ?? ""
    }
}

/// Why recognition failed. `detail` is the provider's own words, for `.service`.
public struct SpeechFailure: Equatable {
    public enum Kind: String {
        case service, closed, connect, timeout, key, permission
        case notEnabled = "not_enabled"
        case quota, busy
    }
    public let kind: Kind
    public let detail: String

    public init(_ kind: Kind, detail: String = "") {
        self.kind = kind
        self.detail = detail
    }
}

public protocol SpeechSocket: AnyObject {
    func send(text: String)
    func send(data: Data)
    func close()
}

/// Runs `work` after `delay` seconds on the recognizer's queue; returns how to cancel it.
public typealias SpeechScheduler = (_ delay: Double, _ work: @escaping () -> Void) -> () -> Void

public protocol SpeechListener: AnyObject {
    func speechReady()
    func speechResult(_ text: String, sentence: Int, final: Bool)
    func speechDone()
    func speechFailed(_ failure: SpeechFailure)
}

public final class SpeechRecognizer {
    public static let sampleRate = 16_000
    public static let maxPendingBytes = sampleRate * 2 * 60
    public static let finishTimeout = 8.0

    private enum State { case connecting, starting, ready, finishing, closed }

    private let config: SpeechConfig
    private let socket: SpeechSocket
    private let schedule: SpeechScheduler
    private weak var listener: SpeechListener?
    private let taskId: String
    private var state = State.connecting
    private var queue: [Data] = []
    private var queuedBytes = 0
    private var cancelPace: (() -> Void)?
    private var cancelTimeout: (() -> Void)?
    private var finishRequested = false
    private var lastFinal = ""

    public init(config: SpeechConfig, socket: SpeechSocket, scheduler: @escaping SpeechScheduler, listener: SpeechListener,
                taskId: String = UUID().uuidString) {
        self.config = config
        self.socket = socket
        self.schedule = scheduler
        self.listener = listener
        self.taskId = taskId
    }

    public func opened() {
        guard state == .connecting else { return }
        state = .starting
        if config.isTencent { return }
        var parameters: [String: Any] = ["format": "pcm", "sample_rate": Self.sampleRate]
        if !config.language.isEmpty { parameters["language_hints"] = [config.language] }
        if let threshold = config.noiseThreshold { parameters["speech_noise_threshold"] = threshold }
        if !config.vocabularyId.isEmpty { parameters["vocabulary_id"] = config.vocabularyId }
        var input: [String: Any] = [:]
        if !config.hotwords.isEmpty {
            input["context"] = [["role": "user", "content": [["type": "input_text", "text": config.hotwords]]]]
        }
        sendFrame("run-task", ["task_group": "audio", "task": "asr", "function": "recognition", "model": config.model,
                               "parameters": parameters, "input": input])
    }

    private func sendFrame(_ action: String, _ payload: [String: Any]) {
        send(["header": ["action": action, "task_id": taskId, "streaming": "duplex"], "payload": payload])
    }

    private func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return }
        socket.send(text: text)
    }

    public func received(_ text: String) {
        guard state != .closed,
              let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return }
        if config.isTencent { tencent(message) } else { bailian(message) }
    }

    public func socketFailed() { fail(SpeechFailure(.connect)) }

    public func socketClosed() { fail(SpeechFailure(.closed)) }

    public func sendAudio(_ chunk: Data) {
        guard state != .closed else { return }
        if config.isTencent {
            if state == .finishing || finishRequested || queuedBytes + chunk.count > Self.maxPendingBytes { return }
            if state == .ready && cancelPace == nil && queue.isEmpty { return socket.send(data: chunk) }
            queue.append(chunk)
            queuedBytes += chunk.count
            if state == .ready && cancelPace == nil { pump() }
        } else if state == .ready {
            socket.send(data: chunk)
        } else if (state == .connecting || state == .starting) && queuedBytes + chunk.count <= Self.maxPendingBytes {
            queue.append(chunk)
            queuedBytes += chunk.count
        }
    }

    public func finish() {
        if finishRequested || state == .closed { return }
        finishRequested = true
        guard state == .ready else { return }
        if !config.isTencent { sendFinish() } else if cancelPace == nil { pump() }
    }

    public func close() {
        guard state != .closed else { return }
        state = .closed
        cancelPace?()
        cancelTimeout?()
        queue.removeAll()
        socket.close()
    }

    private func fail(_ failure: SpeechFailure) {
        guard state != .closed else { return }
        close()
        listener?.speechFailed(failure)
    }

    private func finishing() {
        state = .finishing
        cancelTimeout = schedule(Self.finishTimeout) { [weak self] in self?.fail(SpeechFailure(.timeout)) }
    }

    private func sendFinish() {
        finishing()
        sendFrame("finish-task", ["input": [String: Any]()])
    }

    /// Tencent refuses audio that comes much faster than it was spoken: what waited for the connection goes out at twice real time.
    private func pump() {
        cancelPace = nil
        guard state == .ready else { return }
        if !queue.isEmpty {
            let chunk = queue.removeFirst()
            queuedBytes -= chunk.count
            socket.send(data: chunk)
            let delay = !queue.isEmpty || finishRequested ? Double(chunk.count) / Double(Self.sampleRate * 2) / 2 : 0
            cancelPace = schedule(delay) { [weak self] in self?.pump() }
        } else if finishRequested {
            finishing()
            send(["type": "end"])
        }
    }

    private func tencent(_ message: [String: Any]) {
        guard let code = (message["code"] as? NSNumber)?.intValue else { return }
        if code != 0 { return fail(Self.tencentFailure(code, message["message"] as? String ?? "")) }
        if state == .connecting || state == .starting {
            state = .ready
            listener?.speechReady()
            pump()
        }
        let result = message["result"] as? [String: Any]
        if let result, let words = result["voice_text_str"] as? String, let first = words.first {
            var space = ""
            if let last = lastFinal.last, Self.isAsciiWord(last) || ".,!?".contains(last), Self.isAsciiWord(first) { space = " " }
            let final = (result["slice_type"] as? NSNumber)?.intValue == 2
            listener?.speechResult(space + words, sentence: (result["index"] as? NSNumber)?.intValue ?? 0, final: final)
            if final { lastFinal = words }
        }
        if (message["final"] as? NSNumber)?.intValue == 1 {
            close()
            listener?.speechDone()
        }
    }

    private func bailian(_ message: [String: Any]) {
        guard let header = message["header"] as? [String: Any] else { return }
        switch header["event"] as? String {
        case "task-started":
            state = .ready
            queue.forEach { socket.send(data: $0) }
            queue.removeAll()
            queuedBytes = 0
            listener?.speechReady()
            if finishRequested { sendFinish() }
        case "result-generated":
            guard let output = (message["payload"] as? [String: Any])?["output"] as? [String: Any],
                  let sentence = output["sentence"] as? [String: Any], let words = sentence["text"] as? String,
                  sentence["heartbeat"] as? Bool != true else { return }
            listener?.speechResult(words, sentence: (sentence["sentence_id"] as? NSNumber)?.intValue ?? 0,
                                   final: sentence["sentence_end"] as? Bool == true)
        case "task-finished":
            close()
            listener?.speechDone()
        case "task-failed":
            let reason = header["error_message"] as? String ?? header["error_code"] as? String ?? "unknown error"
            fail(SpeechFailure(.service, detail: String(reason.prefix(200))))
        default:
            break
        }
    }

    private static func isAsciiWord(_ c: Character) -> Bool { c.isASCII && (c.isLetter || c.isNumber) }

    private static func tencentFailure(_ code: Int, _ reason: String) -> SpeechFailure {
        let denied = "permission|unauthorized|\\bCAM\\b|\u{6743}\u{9650}|\u{672A}\u{6388}\u{6743}"
        let kind: SpeechFailure.Kind
        switch code {
        case 4002:
            kind = String(reason.prefix(200)).range(of: denied, options: [.regularExpression, .caseInsensitive]) != nil ? .permission : .key
        case 4003: kind = .notEnabled
        case 4004, 4005: kind = .quota
        case 4006: kind = .busy
        default: kind = .service
        }
        let detail = (4002...4006).contains(code) ? "" : (reason.isEmpty ? "error \(code)" : String(reason.prefix(200)))
        return SpeechFailure(kind, detail: detail)
    }
}
