import XCTest
@testable import TInputKit

final class ModeLabelTests: XCTestCase {
    private let screens = [CGRect(x: 0, y: 0, width: 1000, height: 800)]
    private let pointer = CGPoint(x: 100, y: 100)
    private let line = CGRect(x: 300, y: 400, width: 1, height: 18)

    private let letter = KeyInput(kind: .keyDown, keyCode: 0, characters: "a")

    private func anchor(_ rules: inout ModeLabelRules, _ line: CGRect = .zero, insertionPoint: Bool = true) -> ModeLabelRules.Anchor? {
        rules.anchor([{ line }], hasInsertionPoint: { insertionPoint }, screens: screens)
    }

    private func active(at now: TimeInterval = 0) -> ModeLabelRules {
        var rules = ModeLabelRules()
        rules.used(field: 1, pointer: pointer, at: now)
        return rules
    }

    func testNothingBeforeAField() {
        XCTAssertFalse(ModeLabelRules().visible(secure: false, composing: false, voice: false))
    }

    func testHiddenInSecureFieldsWhileComposingAndWithVoice() {
        let rules = active()
        XCTAssertTrue(rules.visible(secure: false, composing: false, voice: false))
        XCTAssertFalse(rules.visible(secure: true, composing: false, voice: false))
        XCTAssertFalse(rules.visible(secure: false, composing: true, voice: false))
        XCTAssertFalse(rules.visible(secure: false, composing: false, voice: true))
    }

    func testALeftFieldGoesAfterTheDelay() {
        var rules = active()
        rules.left(field: 1, at: 5)
        XCTAssertTrue(rules.leaving)
        XCTAssertEqual(rules.interval(at: 5), ModeLabelRules.leaveDelay, accuracy: 0.001)
        rules.expire(at: 5.1)
        XCTAssertTrue(rules.active)
        rules.expire(at: 5.15)
        XCTAssertFalse(rules.active)
    }

    func testTheNextFieldTakesOverWithoutABlink() {
        var rules = active()
        rules.left(field: 1, at: 5)
        XCTAssertTrue(rules.used(field: 2, pointer: pointer, at: 5.05))
        XCTAssertFalse(rules.leaving)
        rules.expire(at: 6)
        XCTAssertTrue(rules.active)
    }

    func testALateLeaveOfAReplacedFieldChangesNothing() {
        var rules = active()
        rules.used(field: 2, pointer: pointer, at: 1)
        rules.left(field: 1, at: 1)
        XCTAssertFalse(rules.leaving)
    }

    func testAnEventBringsBackAFieldThatHadNoActivation() {
        var rules = active()
        rules.end()
        XCTAssertFalse(rules.active)
        XCTAssertTrue(rules.used(field: 1, pointer: pointer, at: 2))
        XCTAssertTrue(rules.active)
        XCTAssertFalse(rules.used(field: 1, pointer: pointer, at: 3))
    }

    func testTheFirstUsableSourceWins() {
        var rules = active()
        var asked = 0
        let second = { () -> CGRect in asked += 1; return self.line }
        XCTAssertEqual(rules.anchor([{ self.line.offsetBy(dx: 5, dy: 0) }, second], hasInsertionPoint: { true }, screens: screens), .cursor(line.offsetBy(dx: 5, dy: 0)))
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(rules.anchor([{ .zero }, second], hasInsertionPoint: { true }, screens: screens), .cursor(line))
        XCTAssertEqual(asked, 1)
    }

    func testActivationAloneShowsNothingAtThePointer() {
        var rules = active()
        XCTAssertNil(anchor(&rules))
    }

    func testAClickWithoutTypingShowsNothing() {
        var rules = active()
        rules.clicked(pointer: CGPoint(x: 50, y: 60), at: 1)
        XCTAssertNil(anchor(&rules))
    }

    func testTypingShowsThePointerLabelUntilTheNextClick() {
        var rules = active()
        rules.received(letter, switchedMode: false)
        XCTAssertEqual(anchor(&rules), .pointer(pointer))
        // Later events of the same field keep it.
        rules.used(field: 1, pointer: CGPoint(x: 1, y: 1), at: 1)
        XCTAssertEqual(anchor(&rules), .pointer(pointer))
        let clicked = CGPoint(x: 50, y: 60)
        rules.clicked(pointer: clicked, at: 2)
        XCTAssertNil(anchor(&rules))
        rules.received(letter, switchedMode: false)
        XCTAssertEqual(anchor(&rules), .pointer(clicked))
        // Another field starts anew.
        rules.used(field: 2, pointer: pointer, at: 3)
        XCTAssertNil(anchor(&rules))
    }

    func testAShiftTapThatSwitchesTheModeCountsAsTyping() {
        var rules = active()
        rules.received(KeyInput(kind: .flagsChanged, keyCode: 56), switchedMode: true)
        XCTAssertEqual(anchor(&rules), .pointer(pointer))
    }

    func testModifierChangesAndShortcutsAreNotTyping() {
        var rules = active()
        rules.received(KeyInput(kind: .flagsChanged, keyCode: 56, modifiers: .shift), switchedMode: false)
        rules.received(KeyInput(kind: .keyDown, keyCode: 8, characters: "c", modifiers: .command), switchedMode: false)
        rules.received(KeyInput(kind: .keyDown, keyCode: 8, characters: "c", modifiers: .control), switchedMode: false)
        XCTAssertNil(anchor(&rules))
    }

    func testNoInsertionPointShowsNothingAndForgetsTheCursor() {
        var rules = active()
        rules.received(letter, switchedMode: false)
        XCTAssertEqual(anchor(&rules, line), .cursor(line))
        XCTAssertNil(anchor(&rules, insertionPoint: false))
        // The old position does not come back.
        rules.clicked(pointer: pointer, at: 1)
        XCTAssertNil(anchor(&rules))
    }

    func testAUsableRectangleNeedsNoTyping() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line), .cursor(line))
        rules.clicked(pointer: CGPoint(x: 50, y: 60), at: 1)
        XCTAssertEqual(anchor(&rules, line, insertionPoint: false), .cursor(line))
    }

    func testOneFailedQueryKeepsTheCursorPosition() {
        var rules = active()
        _ = anchor(&rules, line)
        rules.clicked(pointer: CGPoint(x: 50, y: 60), at: 1)
        XCTAssertEqual(anchor(&rules), .cursor(line))
        // Another field starts anew.
        rules.used(field: 2, pointer: pointer, at: 2)
        XCTAssertNil(anchor(&rules))
    }

    func testTheLooksSlowDownWithoutInput() {
        var rules = active()
        XCTAssertEqual(rules.interval(at: 9), ModeLabelRules.busyInterval)
        XCTAssertEqual(rules.interval(at: 10), ModeLabelRules.idleInterval)
        rules.scrolled(at: 11)
        XCTAssertEqual(rules.interval(at: 12), ModeLabelRules.busyInterval)
    }

    func testUsableRectangles() {
        XCTAssertTrue(ModeLabelRules.usable(line: line, screens: screens))
        for bad in [CGRect.zero, CGRect(x: 0, y: 0, width: 1, height: 18), CGRect(x: 300, y: 400, width: 1, height: 0),
                    CGRect(x: 300, y: 400, width: 1, height: 500), CGRect(x: 3000, y: 400, width: 1, height: 18),
                    CGRect(x: CGFloat.nan, y: 400, width: 1, height: 18)] {
            XCTAssertFalse(ModeLabelRules.usable(line: bad, screens: screens), "\(bad)")
        }
    }

    func testBesideThePointer() {
        let size = CGSize(width: 20, height: 19)
        XCTAssertEqual(ModeLabelRules.beside(pointer: pointer, size: size, within: screens[0]), CGPoint(x: 114, y: 63))
        XCTAssertEqual(ModeLabelRules.beside(pointer: CGPoint(x: 995, y: 10), size: size, within: screens[0]), CGPoint(x: 980, y: 18))
    }
}
