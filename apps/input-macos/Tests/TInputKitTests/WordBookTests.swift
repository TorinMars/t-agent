import XCTest
@testable import TInputKit

/// Replays test-support/input-words.json, the cases the Android keyboard replays too.
final class WordBookTests: XCTestCase {
    private var fixture: [String: Any] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let data = try! Data(contentsOf: root.appendingPathComponent("test-support/input-words.json"))
        return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
    }

    private func words(_ value: Any?) -> [Word] {
        (value as! [[Any]]).map { Word(code: $0[0] as! String, text: $0[1] as! String, count: $0[2] as! Int, used: Int64($0[3] as! Int), removed: Int64($0[4] as! Int)) }
    }

    private func rime(_ value: Any?) -> [RimeWord] {
        (value as! [[Any]]).map { RimeWord(code: $0[0] as! String, text: $0[1] as! String, commits: $0[2] as! Int) }
    }

    private func sorted(_ words: [Word]) -> [Word] { words.sorted { $0.key < $1.key } }

    func testMergeCases() {
        for test in fixture["cases"] as! [[String: Any]] {
            let name = test["name"] as! String
            let expected = test["expect"] as! [String: Any]
            let held = rime(test["rime"])
            var ledger = WordBook.index(words(test["ledger"]))
            WordBook.observe(&ledger, held, now: Int64(test["now"] as! Int), baseline: test["baseline"] as! Bool)
            WordBook.merge(&ledger, words(test["incoming"]))
            XCTAssertEqual(sorted(Array(ledger.values)), sorted(words(expected["ledger"])), name)
            let plan = (expected["plan"] as! [[Any]]).map { "\($0[0])\t\($0[1])\t\($0[2])\n" }.joined()
            XCTAssertEqual(WordBook.plan(ledger, held), plan, name)
            let before = ledger
            WordBook.merge(&ledger, words(test["incoming"]))
            XCTAssertEqual(ledger, before, name)
        }
    }

    func testTheFileFormat() throws {
        let files = fixture["files"] as! [String: Any]
        let parsed = try WordBook.parse(files["file"] as! String)
        XCTAssertEqual(sorted(parsed), sorted(words(files["words"])))
        XCTAssertEqual(WordBook.format(parsed), files["written"] as! String)
        for row in files["bad"] as! [[String]] {
            XCTAssertThrowsError(try WordBook.parse(row[0])) { XCTAssertEqual(($0 as? WordFileProblem)?.rawValue, row[1]) }
        }
        let exported = WordBook.format([Word(code: "a", text: "x", count: 1, used: 5, removed: 0), Word(code: "b", text: "y", count: 1, used: 1, removed: 5)], onlyAlive: true)
        XCTAssertEqual(try WordBook.parse(exported).count, 1)
    }

    func testLibrimesSnapshot() {
        let snapshot = fixture["rimeSnapshot"] as! [String: Any]
        XCTAssertEqual(WordBook.parseRime(snapshot["text"] as! String), rime(snapshot["words"]))
    }

    private final class Store: WordRemote {
        var epoch = 0
        var devices: [String: WordDevice] = [:]
        var snapshots: [String: String] = [:]
        var removed: [String] = []

        func list() throws -> WordListing { WordListing(epoch: epoch, devices: Array(devices.values), removed: removed) }
        func register(_ device: String, name: String) throws -> Int {
            removed.removeAll { $0 == device }
            devices[device] = WordDevice(id: device, name: name, platform: "mac", hash: devices[device]?.hash, words: 0)
            return epoch
        }
        func get(_ device: String) throws -> String { snapshots[device]! }
        func put(_ device: String, epoch: Int, words: String) throws {
            if epoch != self.epoch { throw WordFault("INPUT_WORDS_DELETED") }
            snapshots[device] = words
            devices[device] = WordDevice(id: device, name: "", platform: "mac", hash: "\(words.hashValue)", words: 0)
        }
        func remove(_ device: String) throws {
            devices[device] = nil
            snapshots[device] = nil
            removed.append(device)
        }
        func removeAll() throws {
            epoch += 1
            devices = [:]
            snapshots = [:]
            removed = []
        }
    }

    func testTwoDevicesShareWordsAndARemovedOneStops() throws {
        let store = Store()
        var ledgers = ["a": WordBook.index([Word(code: "a", text: "alpha", count: 1, used: 5, removed: 0)]),
                       "b": WordBook.index([Word(code: "b", text: "beta", count: 1, used: 5, removed: 0)])]
        var states = ["a": SyncState(device: "a"), "b": SyncState(device: "b")]
        func round(_ id: String) -> SyncOutcome {
            let (next, outcome) = WordSync.round(state: states[id]!, name: id, remote: store, now: 1, hash: { "\($0.hashValue)" }) { incoming in
                WordBook.merge(&ledgers[id]!, incoming)
                return WordBook.format(ledgers[id]!.values)
            }
            states[id] = next
            return outcome
        }
        XCTAssertEqual([round("a"), round("b"), round("a")], [.done, .done, .done])
        XCTAssertEqual(ledgers["a"], ledgers["b"])
        try store.remove("a")
        XCTAssertEqual(round("a"), .off(.removed))
        try store.removeAll()
        XCTAssertEqual(round("b"), .off(.deleted))
    }

    func testTheRecordIsKeptOnlyWhenTheDictionaryWasWritten() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("t-input-words-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let record = WordsRecord(ledger: folder.appendingPathComponent("ledger.tsv"))
        struct Refused: Error {}
        let word = Word(code: "a", text: "alpha", count: 1, used: 5, removed: 0)
        XCTAssertThrowsError(try record.merge([word], now: 9, snapshot: { "" }, write: { _ in throw Refused() }))
        XCTAssertFalse(FileManager.default.fileExists(atPath: record.ledger.path))
        var written = ""
        XCTAssertEqual(try record.merge([word], now: 9, snapshot: { "" }, write: { written = $0 }), [word])
        XCTAssertEqual(written, "alpha\ta\t1\n")
    }
}
