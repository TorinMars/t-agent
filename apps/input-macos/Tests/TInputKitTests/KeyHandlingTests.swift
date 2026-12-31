import XCTest
@testable import TInputKit

/// Letters compose; space commits "<letters>!"; digits pick; comma commits a Chinese comma.
final class FakeEngine: InputEngine {
    var isReady = true
    var rawInput = ""
    var keys: [(Int32, Int32)] = []
    var selected: [Int] = []
    var pagedBack: [Bool] = []
    private var commit: String?

    func processKey(_ key: Int32, mask: Int32) -> Bool {
        keys.append((key, mask))
        if mask & (RimeKey.controlMask | RimeKey.altMask) != 0 { return false }
        switch key {
        case 0x61...0x7a: rawInput.append(Character(UnicodeScalar(UInt8(key))))
        case 0x20 where !rawInput.isEmpty: commit = rawInput + "!"; rawInput = ""
        case 0x2c where rawInput.isEmpty: commit = "\u{FF0C}"
        case 0xff1b where !rawInput.isEmpty: rawInput = ""
        default: return false
        }
        return true
    }

    func takeCommit() -> String? {
        defer { commit = nil }
        return commit
    }

    func composition() -> Composition? {
        rawInput.isEmpty ? nil : Composition(preedit: rawInput, cursor: rawInput.utf16.count, candidates: [Candidate(text: rawInput)])
    }

    func clear() { rawInput = "" }
    func selectCandidate(at index: Int) { selected.append(index); commit = "picked"; rawInput = "" }
    func changePage(backward: Bool) { pagedBack.append(backward) }
}

private func key(_ characters: String, _ keyCode: Int = 0, _ modifiers: Modifiers = [], plain: String? = nil) -> KeyInput {
    KeyInput(kind: .keyDown, keyCode: keyCode, characters: characters, plainCharacters: plain, modifiers: modifiers)
}

private func flags(_ modifiers: Modifiers, _ keyCode: Int = 56, at time: Double = 0) -> KeyInput {
    KeyInput(kind: .flagsChanged, keyCode: keyCode, modifiers: modifiers, time: time)
}

final class KeyHandlerTests: XCTestCase {
    private var engine = FakeEngine()
    private var modes = ModeState()
    private lazy var handler = KeyHandler(engine: engine, modes: modes)

    /// The tests type Chinese; the start in English has a test of its own.
    override func setUp() {
        super.setUp()
        modes.set(.chinese)
    }

    private func send(_ input: KeyInput, secure: Bool = false) -> KeyResult {
        handler.handle(input, secure: secure)
    }

    private func typeText(_ text: String) {
        for character in text { _ = send(key(String(character))) }
    }

    private func tapShift(_ keyCode: Int = 56) -> KeyResult {
        _ = send(flags(.shift, keyCode, at: 1))
        return send(flags([], keyCode, at: 1.1))
    }

    func testStartsInEnglishAndKeepsTheChosenMode() {
        modes = ModeState()
        XCTAssertEqual(modes.mode, .english)
        XCTAssertFalse(send(key("a")).handled)
        XCTAssertTrue(engine.keys.isEmpty)
        _ = tapShift()
        XCTAssertEqual(modes.mode, .chinese)
        // Another text field shares the mode.
        let other = KeyHandler(engine: FakeEngine(), modes: modes)
        XCTAssertTrue(other.handle(key("n"), secure: false).handled)
    }

    func testLettersCompose() {
        let result = send(key("n"))
        XCTAssertTrue(result.handled)
        XCTAssertTrue(result.changed)
        XCTAssertEqual(result.composition?.preedit, "n")
        XCTAssertNil(result.commit)
    }

    func testSpaceCommitsAndEndsComposing() {
        typeText("ni")
        let result = send(key(" ", 49))
        XCTAssertEqual(result.commit, "ni!")
        XCTAssertNil(result.composition)
        XCTAssertTrue(result.changed)
    }

    func testUnusedKeyPassesThroughWithoutAChange() {
        let result = send(key("\u{f702}", 123))
        XCTAssertFalse(result.handled)
        XCTAssertFalse(result.changed)
        XCTAssertEqual(engine.keys.first?.0, 0xff51)
    }

    func testPunctuationCommitsWhenNothingIsComposed() {
        XCTAssertEqual(send(key(",", 43)).commit, "\u{FF0C}")
    }

    func testShiftTapSwitchesBothWays() {
        _ = tapShift()
        XCTAssertEqual(modes.mode, .english)
        _ = tapShift(60)
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testEnglishModeDoesNotReachTheEngine() {
        _ = tapShift()
        XCTAssertFalse(send(key("a")).handled)
        XCTAssertTrue(engine.keys.isEmpty)
    }

    func testSwitchingWhileComposingInsertsTheLetters() {
        typeText("abc")
        let result = tapShift()
        XCTAssertEqual(result.commit, "abc")
        XCTAssertNil(result.composition)
        XCTAssertTrue(result.changed)
        XCTAssertEqual(modes.mode, .english)
        XCTAssertEqual(engine.rawInput, "")
    }

    func testShiftUsedForACapitalDoesNotSwitch() {
        _ = send(flags(.shift, at: 1))
        _ = send(key("A", 0, .shift))
        _ = send(flags([], at: 1.1))
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testHeldShiftDoesNotSwitch() {
        _ = send(flags(.shift, at: 1))
        _ = send(flags([], at: 2))
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testShiftWithACommandKeyOrBothShiftsDoNotSwitch() {
        _ = send(flags([.command], 55, at: 1))
        _ = send(flags([.command, .shift], at: 1))
        _ = send(flags([.command], at: 1.1))
        _ = send(flags(.shift, 56, at: 2))
        _ = send(flags(.shift, 60, at: 2.05))
        _ = send(flags(.shift, 56, at: 2.1))
        _ = send(flags([], 60, at: 2.15))
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testShiftClickDoesNotSwitch() {
        _ = send(flags(.shift, at: 1))
        handler.mouseUsed()
        _ = send(flags([], at: 1.1))
        XCTAssertEqual(modes.mode, .chinese)
    }

    /// Sends one Shift change and says whether it switched the mode.
    private func switches(_ modifiers: Modifiers, _ keyCode: Int = 56, at time: Double) -> Bool {
        let before = modes.mode
        _ = send(flags(modifiers, keyCode, at: time))
        return modes.mode != before
    }

    func testRepeatedShiftEventsSwitchOnce() {
        XCTAssertFalse(switches(.shift, at: 1))
        XCTAssertFalse(switches(.shift, at: 1))
        XCTAssertTrue(switches([], at: 1.1))
        XCTAssertFalse(switches([], at: 1.1))
    }

    func testRepeatedShiftPressKeepsTheFirstTime() {
        _ = send(flags(.shift, at: 1))
        _ = send(flags(.shift, at: 1.4))
        XCTAssertFalse(switches([], at: 1.6))
    }

    func testShiftTapDeliveredAgainSwitchesOnce() {
        _ = send(flags(.shift, at: 1))
        XCTAssertTrue(switches([], at: 1.1))
        XCTAssertFalse(switches(.shift, at: 1))
        XCTAssertFalse(switches([], at: 1.1))
    }

    func testRepeatedShiftPressAfterALetterDoesNotSwitch() {
        _ = send(flags(.shift, at: 1))
        _ = send(key("A", 0, .shift))
        XCTAssertFalse(switches(.shift, at: 1))
        XCTAssertFalse(switches([], at: 1.1))
        XCTAssertFalse(switches([], at: 1.1))
    }

    func testRepeatedEventsOfBothShiftsDoNotSwitch() {
        for (modifiers, keyCode, time) in [(Modifiers.shift, 56, 1.0), (.shift, 60, 1.05), (.shift, 56, 1.1)] {
            XCTAssertFalse(switches(modifiers, keyCode, at: time))
            XCTAssertFalse(switches(modifiers, keyCode, at: time))
        }
        XCTAssertFalse(switches([], 60, at: 1.15))
        XCTAssertFalse(switches([], 60, at: 1.15))
    }

    func testTwoRealShiftTapsSwitchTwice() {
        for time in [1.0, 2.0] {
            XCTAssertFalse(switches(.shift, at: time))
            XCTAssertFalse(switches(.shift, at: time))
            XCTAssertTrue(switches([], at: time + 0.1))
            XCTAssertFalse(switches([], at: time + 0.1))
        }
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testALostShiftReleaseCostsOneTapAtMost() {
        _ = send(flags(.shift, at: 1))
        XCTAssertFalse(switches(.shift, at: 5))
        XCTAssertFalse(switches([], at: 5.1))
        _ = send(flags(.shift, at: 6))
        XCTAssertTrue(switches([], at: 6.1))
    }

    func testModeChangeIsReported() {
        var seen: [InputMode] = []
        modes.onChange = { seen.append($0) }
        _ = handler.switchMode(to: .english)
        _ = handler.switchMode(to: .english)
        _ = handler.switchMode(to: .chinese)
        XCTAssertEqual(seen, [.english, .chinese])
    }

    func testLeavingAFieldWithNothingTypedChangesNothing() {
        XCTAssertEqual(handler.commitRaw(), KeyResult())
        typeText("ab")
        XCTAssertEqual(handler.commitRaw().commit, "ab")
        XCTAssertEqual(handler.commitRaw(), KeyResult())
    }

    func testPasswordFieldNeverReachesTheEngine() {
        XCTAssertFalse(send(key("p"), secure: true).handled)
        _ = send(flags(.shift, at: 1), secure: true)
        _ = send(flags([], at: 1.1), secure: true)
        XCTAssertTrue(engine.keys.isEmpty)
        XCTAssertEqual(modes.mode, .chinese)
    }

    func testPasswordFieldDropsWhatWasBeingTyped() {
        typeText("ab")
        let result = send(key("c"), secure: true)
        XCTAssertNil(result.commit)
        XCTAssertTrue(result.changed)
        XCTAssertEqual(engine.rawInput, "")
    }

    func testCommandShortcutInsertsTheLettersAndPassesOn() {
        typeText("ab")
        let result = send(key("v", 9, .command))
        XCTAssertFalse(result.handled)
        XCTAssertEqual(result.commit, "ab")
        XCTAssertFalse(send(key("v", 9, .command)).changed)
    }

    func testControlKeysBelongToTheApplicationUnlessComposing() {
        XCTAssertFalse(send(key("\u{1}", 0, .control, plain: "a")).handled)
        XCTAssertTrue(engine.keys.isEmpty)
        typeText("ab")
        _ = send(key("\u{1}", 0, .control, plain: "a"))
        XCTAssertEqual(engine.keys.last?.0, 0x61)
        XCTAssertEqual(engine.keys.last?.1, RimeKey.controlMask)
    }

    func testNothingHappensUntilTheEngineIsReady() {
        engine.isReady = false
        XCTAssertFalse(send(key("a")).handled)
        XCTAssertTrue(engine.keys.isEmpty)
    }

    func testClickingACandidateAndPaging() {
        typeText("ab")
        XCTAssertEqual(handler.selectCandidate(at: 2).commit, "picked")
        XCTAssertEqual(engine.selected, [2])
        _ = handler.changePage(backward: true)
        XCTAssertEqual(engine.pagedBack, [true])
    }
}

final class KeyTests: XCTestCase {
    func testKeysyms() {
        XCTAssertEqual(RimeKey.keysym(for: key("\u{7f}", 51)), 0xff08)
        XCTAssertEqual(RimeKey.keysym(for: key("\r", 36)), 0xff0d)
        XCTAssertEqual(RimeKey.keysym(for: key("=", 24)), 0x3d)
        XCTAssertEqual(RimeKey.keysym(for: key("-", 27)), 0x2d)
        XCTAssertEqual(RimeKey.keysym(for: key("A", 0, .shift)), 0x41)
        XCTAssertEqual(RimeKey.keysym(for: key("1", 83)), 0xffb1)
        XCTAssertNil(RimeKey.keysym(for: key("é")))
        XCTAssertNil(RimeKey.keysym(for: key("")))
    }

    func testMask() {
        XCTAssertEqual(RimeKey.mask(for: [.shift, .control, .option, .capsLock]), 0b1111)
        XCTAssertEqual(RimeKey.mask(for: .command), 0)
    }
}
