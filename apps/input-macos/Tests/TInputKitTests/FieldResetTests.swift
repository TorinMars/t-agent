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

    func testARepeatedActivateKeepsTheMode() {
        _ = rule.activated(field: 1, at: 0)
        XCTAssertFalse(rule.activated(field: 1, at: 0.1))
        XCTAssertFalse(rule.activated(field: 1, at: 100))
    }
}
