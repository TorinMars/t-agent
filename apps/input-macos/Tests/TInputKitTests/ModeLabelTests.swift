import XCTest
@testable import TInputKit

final class ModeLabelTests: XCTestCase {
    private let screens = [CGRect(x: 0, y: 0, width: 1000, height: 800)]
    private let line = CGRect(x: 300, y: 400, width: 1, height: 18)

    private func anchor(_ rules: inout ModeLabelRules, _ line: CGRect = .zero, insertionPoint: Bool = true,
                        at now: TimeInterval) -> CGRect? {
        guard case .show(let shown) = place(&rules, [{ line }], insertionPoint: insertionPoint, at: now) else { return nil }
        return shown
    }

    private func place(_ rules: inout ModeLabelRules, _ sources: [() -> CGRect], insertionPoint: Bool = true,
                       allowed: Bool = true, at now: TimeInterval) -> ModeLabelPlacement {
        guard let ticket = rules.beginLook() else { return .skipped }
        let answer = ModeLabelAnswer.ask(sources, hasInsertionPoint: { insertionPoint }, screens: screens)
        return rules.endLook(ticket, answer, allowed: allowed, at: now)
    }

    /// A look whose app lets events through while it is asked.
    private func look(_ looks: ModeLabelLook, allowed: @escaping () -> Bool = { true }, at now: TimeInterval = 1,
                      whileAsked: @escaping () -> Void = {}) -> ModeLabelPlacement {
        looks.look([{ whileAsked(); return self.line }], hasInsertionPoint: { true }, screens: screens, allowed: allowed, now: { now })
    }

    private func looks() -> ModeLabelLook {
        let looks = ModeLabelLook()
        looks.rules.used(field: 1, at: 0)
        return looks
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
        XCTAssertEqual(place(&rules, [{ self.line.offsetBy(dx: 5, dy: 0) }, second], at: 1), .show(line.offsetBy(dx: 5, dy: 0)))
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(place(&rules, [{ .zero }, second], at: 1), .show(line))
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

    func testTheFieldCanBeUsedAndLeftWhileTheAppIsAsked() {
        let cases: [(String, (ModeLabelLook) -> Void)] = [
            ("left", { $0.rules.left(field: 1, at: 1) }),
            ("another field", { $0.rules.used(field: 2, at: 1) }),
            ("left and back", { $0.rules.left(field: 1, at: 1); $0.rules.used(field: 1, at: 1) }),
            ("deselected", { $0.rules.end() }),
            ("clicked", { $0.rules.clicked(at: 1) }),
        ]
        for (name, event) in cases {
            let looks = looks()
            XCTAssertEqual(look(looks, whileAsked: { event(looks) }), .stale, name)
            // The stale answer was not remembered as the last cursor position.
            looks.rules.used(field: 1, at: 1)
            XCTAssertEqual(looks.look([], hasInsertionPoint: { true }, screens: screens, allowed: { true }, now: { 1.01 }), .hide, name)
        }
    }

    func testAKeyOrAScrollWhileTheAppIsAskedKeepsTheAnswer() {
        let looks = looks()
        XCTAssertEqual(look(looks, whileAsked: {
            looks.rules.used(field: 1, at: 1)
            looks.rules.scrolled(at: 1)
            looks.rules.left(field: 9, at: 1)
        }), .show(line))
    }

    func testAnAnswerIsDroppedWhenTheLabelMayNoLongerShow() {
        let looks = looks()
        // Secure input, composing or voice input began while the app was asked.
        var composing = false
        XCTAssertEqual(look(looks, allowed: { !composing }, whileAsked: { composing = true }), .stale)
        XCTAssertEqual(looks.look([], hasInsertionPoint: { true }, screens: screens, allowed: { true }, now: { 1.01 }), .hide)
    }

    func testNoSecondLookWhileOneIsAsking() {
        let looks = looks()
        var nested: ModeLabelPlacement?
        var asked = 0
        XCTAssertEqual(look(looks, whileAsked: {
            nested = self.look(looks, whileAsked: { asked += 1 })
            // Also not for a field that came meanwhile.
            looks.rules.used(field: 2, at: 1)
            XCTAssertEqual(self.look(looks, whileAsked: { asked += 1 }), .skipped)
        }), .stale)
        XCTAssertEqual(nested, .skipped)
        XCTAssertEqual(asked, 0)
        XCTAssertEqual(look(looks), .show(line))
    }

    func testNoLookWithoutAFieldOrOnceItIsLeft() {
        XCTAssertEqual(look(ModeLabelLook()), .skipped)
        let looks = looks()
        looks.rules.left(field: 1, at: 1)
        XCTAssertEqual(look(looks), .skipped)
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
