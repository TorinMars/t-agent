import XCTest
@testable import TInputKit

final class VoiceTests: XCTestCase {
    private func press(_ key: inout VoiceKey) -> VoiceKey.Action { key.flagsChanged(keyCode: VoiceKey.keyCode, modifiers: [.option]) }
    private func release(_ key: inout VoiceKey) -> VoiceKey.Action { key.flagsChanged(keyCode: VoiceKey.keyCode, modifiers: []) }

    func testHoldThenRelease() {
        var key = VoiceKey()
        XCTAssertEqual(press(&key), .arm)
        XCTAssertTrue(key.held())
        XCTAssertEqual(release(&key), .release)
        XCTAssertEqual(key.state, .waiting)
    }

    func testShortPressNeverRecords() {
        var key = VoiceKey()
        _ = press(&key)
        XCTAssertEqual(release(&key), .disarm)
        XCTAssertFalse(key.held())
    }

    func testOptionUsedAsAModifier() {
        var key = VoiceKey()
        _ = press(&key)
        XCTAssertEqual(key.keyDown(keyCode: 123).action, .disarm)
        XCTAssertFalse(key.held())
        var other = VoiceKey()
        _ = press(&other)
        XCTAssertEqual(other.flagsChanged(keyCode: 56, modifiers: [.option, .shift]), .disarm)
        var held = VoiceKey()
        XCTAssertEqual(held.flagsChanged(keyCode: VoiceKey.keyCode, modifiers: [.option, .command]), .none)
        XCTAssertEqual(held.flagsChanged(keyCode: 58, modifiers: [.option]), .none, "left Option does nothing")
    }

    func testRepeatedEventsOfTheVoiceKey() {
        var key = VoiceKey()
        XCTAssertEqual(press(&key), .arm)
        XCTAssertEqual(press(&key), .none)
        XCTAssertTrue(key.held())
        XCTAssertEqual(release(&key), .release)
        XCTAssertEqual(release(&key), .none)
        var tapped = VoiceKey()
        _ = press(&tapped)
        XCTAssertEqual(release(&tapped), .disarm)
        XCTAssertEqual(release(&tapped), .none)
        XCTAssertFalse(tapped.held())
    }

    func testRightOptionWhileLeftOptionIsHeld() {
        var key = VoiceKey()
        for _ in 0..<2 { XCTAssertEqual(key.flagsChanged(keyCode: 58, modifiers: [.option]), .none) }
        for _ in 0..<2 { XCTAssertEqual(press(&key), .none) }
        // Right Option is released, left is still held.
        for _ in 0..<2 { XCTAssertEqual(press(&key), .none) }
        XCTAssertFalse(key.held())
        _ = key.flagsChanged(keyCode: 58, modifiers: [])
        XCTAssertEqual(press(&key), .arm)
    }

    func testEscapeAndOtherKeys() {
        var key = VoiceKey()
        _ = press(&key)
        _ = key.held()
        let escape = key.keyDown(keyCode: VoiceKey.escape)
        XCTAssertEqual(escape.action, .cancel)
        XCTAssertTrue(escape.handled)
        _ = press(&key)
        _ = key.held()
        _ = release(&key)
        let letter = key.keyDown(keyCode: 0)
        XCTAssertEqual(letter.action, .commitNow)
        XCTAssertFalse(letter.handled)
    }

    func testAKeyLetGoWhileTheAppIsAskedRecordsNothing() {
        var held = VoiceKey()
        _ = press(&held)
        XCTAssertTrue(held.held())
        XCTAssertTrue(held.stillRecording())
        XCTAssertEqual(release(&held), .release)
        XCTAssertFalse(held.stillRecording())
        XCTAssertEqual(held.state, .idle)
        // Cancelled by Escape or a leave, then pressed again: the new press stays.
        held.reset()
        XCTAssertFalse(held.stillRecording())
        _ = press(&held)
        XCTAssertFalse(held.stillRecording())
        XCTAssertEqual(held.state, .armed)
    }

    func testText() {
        var text = VoiceText()
        text.result("hel", final: false)
        text.result("hello. ", final: true)
        text.result("wor", final: false)
        XCTAssertEqual(text.text, "hello. wor")
    }

    func testTokenAnswers() {
        func of(_ status: Int, _ body: String) -> TokenAnswer { .of(status: status, body: Data(body.utf8)) }
        XCTAssertEqual(of(0, ""), .problem(.offline))
        XCTAssertEqual(of(404, ""), .problem(.unavailable))
        XCTAssertEqual(of(409, "{\"error\":\"Voice input not configured yet\"}"), .problem(.notConfigured("Voice input not configured yet")))
        XCTAssertEqual(of(200, "{\"provider\":\"tencent\",\"url\":\"ws://x\"}"), .problem(.engine("")))
        XCTAssertEqual(of(200, "{\"url\":\"wss://x\"}"), .problem(.engine("")))
        guard case .config(let config) = of(200, "{\"provider\":\"tencent\",\"url\":\"wss://x\"}") else { return XCTFail() }
        XCTAssertEqual(config.address, "wss://x")
    }

    func testEngineAccess() {
        XCTAssertNil(EngineAccess(data: Data("{}".utf8)))
        XCTAssertEqual(EngineAccess(data: Data("{\"port\":3000,\"token\":\"t\"}".utf8))?.port, 3000)
        let home = URL(fileURLWithPath: "/Users/me")
        XCTAssertEqual(EngineAccess.file(environment: [:], home: home).path, "/Users/me/.tagent/input-speech.json")
        XCTAssertEqual(EngineAccess.file(environment: ["T_INPUT_HOME": "/tmp/x"], home: home).path, "/tmp/x/input-speech.json")
    }
}
