import XCTest
@testable import TInputKit

/// Replays test-support/speech-protocol.json, the exchanges the page (test/speech-protocol.test.js) and the Android keyboard replay too.
final class SpeechProtocolTests: XCTestCase {
    private final class Recorded: SpeechSocket, SpeechListener {
        var sends: [[String: Any]] = []
        var events: [[String: Any]] = []
        private var later: [(id: Int, delay: Double, work: () -> Void)] = []
        private var next = 0

        func send(text: String) {
            var json = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
            if var header = json["header"] as? [String: Any] {
                header["task_id"] = "*"
                json["header"] = header
            }
            sends.append(["json": json])
        }
        func send(data: Data) { sends.append(["bytes": data.count]) }
        func close() {}
        func speechReady() { events.append(["event": "ready"]) }
        func speechResult(_ text: String, sentence: Int, final: Bool) {
            events.append(["event": "result", "text": text, "id": sentence, "final": final])
        }
        func speechDone() { events.append(["event": "done"]) }
        func speechFailed(_ failure: SpeechFailure) { events.append(["event": "error", "kind": failure.kind.rawValue]) }

        func schedule(_ delay: Double, _ work: @escaping () -> Void) -> () -> Void {
            next += 1
            let id = next
            later.append((id, delay, work))
            return { [weak self] in self?.later.removeAll { $0.id == id } }
        }

        /// The pacing, not the finish time-out, which waits for the provider.
        func drain() {
            while let index = later.firstIndex(where: { $0.delay < SpeechRecognizer.finishTimeout }) {
                later.remove(at: index).work()
            }
        }
    }

    func testEveryRecordedExchange() throws {
        // apps/input-macos/Tests/TInputKitTests/<this file>
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let data = try Data(contentsOf: root.appendingPathComponent("test-support/speech-protocol.json"))
        let file = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(file["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 10)
        for one in cases {
            let name = one["name"] as? String ?? "?"
            let config = SpeechConfig(json: one["config"] as? [String: Any] ?? [:])
            XCTAssertEqual(config.address, one["url"] as? String, name)
            let seen = Recorded()
            let recognizer = SpeechRecognizer(config: config, socket: seen, scheduler: seen.schedule, listener: seen)
            for (index, step) in (one["steps"] as? [[String: Any]] ?? []).enumerated() {
                if step["open"] as? Bool == true { recognizer.opened() }
                else if let server = step["server"] {
                    recognizer.received(String(data: try JSONSerialization.data(withJSONObject: server), encoding: .utf8)!)
                } else if let bytes = step["audio"] as? Int { recognizer.sendAudio(Data(count: bytes)) }
                else if step["finish"] as? Bool == true { recognizer.finish() }
                else if step["socket"] as? String == "close" { recognizer.socketClosed() }
                else if step["socket"] as? String == "error" { recognizer.socketFailed() }
                seen.drain()
                XCTAssertEqual(seen.sends as NSArray, step["sends"] as? NSArray, "\(name) step \(index): sends")
                let expected = (step["events"] as? [[String: Any]] ?? []).map { $0.filter { $0.key != "message" } }
                XCTAssertEqual(seen.events as NSArray, expected as NSArray, "\(name) step \(index): events")
                seen.sends = []
                seen.events = []
            }
        }
    }
}
