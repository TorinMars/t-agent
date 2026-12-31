import XCTest
@testable import TInputKit

final class FieldResetTests: XCTestCase {
    private var rule = FieldReset()

    func testTheFirstFieldResets() {
        XCTAssertTrue(rule.activated(field: 1, at: 0))
    }

    func testSwitchingAwayAndBackResetsBothTimes() {
        _ = rule.activated(field: 1, at: 0)
        rule.left(field: 1, at: 1)
        XCTAssertTrue(rule.activated(field: 2, at: 1.01))
        rule.left(field: 2, at: 1.1)
        // Sooner than the bounce time, but another field was entered in between.
        XCTAssertTrue(rule.activated(field: 1, at: 1.2))
    }

    func testAQuickBounceOfOneFieldKeepsTheMode() {
        _ = rule.activated(field: 1, at: 0)
        rule.left(field: 1, at: 5)
        XCTAssertFalse(rule.activated(field: 1, at: 5.4))
        // Each leave starts the time anew.
        rule.left(field: 1, at: 6)
        XCTAssertFalse(rule.activated(field: 1, at: 6.1))
    }

    func testEnteringTheSameFieldLaterResets() {
        _ = rule.activated(field: 1, at: 0)
        rule.left(field: 1, at: 5)
        // A repeated leave does not move the time of the first.
        rule.left(field: 1, at: 5.4)
        XCTAssertTrue(rule.activated(field: 1, at: 5.5))
    }

    func testTheNewFieldActivatedBeforeTheOldOneIsLeft() {
        _ = rule.activated(field: 1, at: 0)
        XCTAssertTrue(rule.activated(field: 2, at: 1))
        rule.left(field: 1, at: 1.01)
        // The late leave of the old field says nothing about the new one.
        XCTAssertFalse(rule.activated(field: 2, at: 9))
        rule.left(field: 2, at: 10)
        XCTAssertTrue(rule.activated(field: 1, at: 10.01))
    }

    func testAChoiceBeforeTheFirstFieldIsKeptOnce() {
        rule.chosen()
        XCTAssertFalse(rule.activated(field: 1, at: 0))
        rule.left(field: 1, at: 1)
        XCTAssertTrue(rule.activated(field: 2, at: 2))
    }

    func testAChoiceAfterAFieldWasLeftIsKeptByTheNextActivationOnly() {
        _ = rule.activated(field: 1, at: 0)
        rule.left(field: 1, at: 1)
        rule.chosen()
        rule.chosen()
        XCTAssertFalse(rule.activated(field: 2, at: 5))
        rule.left(field: 2, at: 6)
        XCTAssertTrue(rule.activated(field: 1, at: 7))
    }

    func testTheSameFieldEnteredAgainUsesUpTheHeldChoice() {
        _ = rule.activated(field: 1, at: 0)
        rule.left(field: 1, at: 1)
        rule.chosen()
        XCTAssertFalse(rule.activated(field: 1, at: 9))
        rule.left(field: 1, at: 10)
        XCTAssertTrue(rule.activated(field: 1, at: 20))
    }

    func testAChoiceWithAFieldActiveIsNotHeld() {
        _ = rule.activated(field: 1, at: 0)
        rule.chosen()
        rule.left(field: 1, at: 1)
        XCTAssertTrue(rule.activated(field: 2, at: 2))
        // Also when the new field was activated before the old one was left.
        rule.left(field: 1, at: 2.1)
        rule.chosen()
        XCTAssertTrue(rule.activated(field: 3, at: 3))
    }

    func testARepeatedActivateKeepsTheMode() {
        _ = rule.activated(field: 1, at: 0)
        XCTAssertFalse(rule.activated(field: 1, at: 0.1))
        XCTAssertFalse(rule.activated(field: 1, at: 100))
    }
}
