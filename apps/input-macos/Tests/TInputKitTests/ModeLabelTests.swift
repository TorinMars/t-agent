import XCTest
@testable import TInputKit

final class ModeLabelTests: XCTestCase {
    private let screens = [CGRect(x: 0, y: 0, width: 1000, height: 800)]
    private let line = CGRect(x: 300, y: 400, width: 1, height: 18)

    private func anchor(_ rules: inout ModeLabelRules, _ line: CGRect = .zero, insertionPoint: Bool = true,
                        at now: TimeInterval) -> CGRect? {
        rules.anchor([{ line }], hasInsertionPoint: { insertionPoint }, screens: screens, at: now)
    }

    private func active(at now: TimeInterval = 0) -> ModeLabelRules {
        var rules = ModeLabelRules()
        rules.used(field: 1, at: now)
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
        XCTAssertTrue(rules.used(field: 2, at: 5.05))
        XCTAssertFalse(rules.leaving)
        rules.expire(at: 6)
        XCTAssertTrue(rules.active)
    }

    func testALateLeaveOfAReplacedFieldChangesNothing() {
        var rules = active()
        rules.used(field: 2, at: 1)
        rules.left(field: 1, at: 1)
        XCTAssertFalse(rules.leaving)
    }

    func testAnEventBringsBackAFieldThatHadNoActivation() {
        var rules = active()
        rules.end()
        XCTAssertFalse(rules.active)
        XCTAssertTrue(rules.used(field: 1, at: 2))
        XCTAssertTrue(rules.active)
        XCTAssertFalse(rules.used(field: 1, at: 3))
    }

    func testTheFirstUsableSourceWins() {
        var rules = active()
        var asked = 0
        let second = { () -> CGRect in asked += 1; return self.line }
        XCTAssertEqual(rules.anchor([{ self.line.offsetBy(dx: 5, dy: 0) }, second], hasInsertionPoint: { true }, screens: screens, at: 1),
                       line.offsetBy(dx: 5, dy: 0))
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(rules.anchor([{ .zero }, second], hasInsertionPoint: { true }, screens: screens, at: 1), line)
        XCTAssertEqual(asked, 1)
    }

    func testNoLabelForAFieldThatNeverGaveARectangle() {
        var rules = active()
        XCTAssertNil(anchor(&rules, at: 0.1))
        // Also after typing.
        rules.used(field: 1, at: 1)
        XCTAssertNil(anchor(&rules, at: 1.1))
    }

    func testAShortFailureKeepsThePosition() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line, at: 1), line)
        XCTAssertEqual(anchor(&rules, at: 1.2), line)
        XCTAssertEqual(rules.interval(at: 1.2), 0.101, accuracy: 0.001)
        XCTAssertNil(anchor(&rules, at: 1.31))
        XCTAssertEqual(rules.interval(at: 1.31), ModeLabelRules.busyInterval)
        XCTAssertNil(anchor(&rules, at: 1.32))
    }

    func testAClickThenAFailedQueryHides() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line, at: 1), line)
        rules.clicked(at: 1.05)
        XCTAssertNil(anchor(&rules, at: 1.1))
        // It comes back as soon as the app reports a cursor again.
        XCTAssertEqual(anchor(&rules, line, at: 1.3), line)
    }

    func testNoInsertionPointHidesAtOnceAndForgets() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line, at: 1), line)
        XCTAssertNil(anchor(&rules, insertionPoint: false, at: 1.05))
        XCTAssertNil(anchor(&rules, at: 1.1))
    }

    func testAUsableRectangleShows() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line, at: 0.1), line)
        XCTAssertEqual(anchor(&rules, line, insertionPoint: false, at: 5), line)
    }

    func testAnotherFieldStartsAnew() {
        var rules = active()
        XCTAssertEqual(anchor(&rules, line, at: 1), line)
        rules.used(field: 2, at: 1.05)
        XCTAssertNil(anchor(&rules, at: 1.1))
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
}
