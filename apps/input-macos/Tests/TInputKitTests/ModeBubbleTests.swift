import XCTest
@testable import TInputKit

final class ModeBubbleTests: XCTestCase {
    func testAFieldThatBecomesActiveShowsTheMark() {
        var rules = ModeBubbleRules()
        XCTAssertFalse(rules.hasField)
        XCTAssertEqual(rules.activated(field: 1, app: "a", at: 10), .show)
        XCTAssertTrue(rules.hasField)
    }

    func testLeavingAndComingBackAtOnceDoesNotRepeatIt() {
        var rules = ModeBubbleRules()
        _ = rules.activated(field: 1, app: "a", at: 10)
        for step in 0..<20 {
            let now = 11 + Double(step)
            XCTAssertTrue(rules.deactivated(field: 1, at: now))
            XCTAssertEqual(rules.activated(field: 1, app: "a", at: now + 0.05), .keep, "at \(now)")
        }
    }

    func testActivatedAgainWithoutLeavingDoesNotRepeatIt() {
        var rules = ModeBubbleRules()
        _ = rules.activated(field: 1, app: "a", at: 10)
        XCTAssertEqual(rules.activated(field: 2, app: "a", at: 60), .keep)
    }

    func testAnotherAppShowsItAndTheFirstOneBackSoonDoesNot() {
        var rules = ModeBubbleRules()
        _ = rules.activated(field: 1, app: "a", at: 10)
        _ = rules.deactivated(field: 1, at: 20)
        XCTAssertEqual(rules.activated(field: 2, app: "b", at: 20.1), .show)
        _ = rules.deactivated(field: 2, at: 20.5)
        XCTAssertEqual(rules.activated(field: 1, app: "a", at: 20.6), .keep)
    }

    func testAnAppLeftAWhileAgoShowsItAgain() {
        var rules = ModeBubbleRules()
        _ = rules.activated(field: 1, app: "a", at: 10)
        _ = rules.deactivated(field: 1, at: 11)
        XCTAssertEqual(rules.activated(field: 1, app: "a", at: 11 + ModeBubbleRules.quiet), .show)
    }

    func testTheLateLeaveOfAReplacedFieldChangesNothing() {
        var rules = ModeBubbleRules()
        _ = rules.activated(field: 1, app: "a", at: 10)
        _ = rules.activated(field: 2, app: "b", at: 11)
        XCTAssertFalse(rules.deactivated(field: 1, at: 11.1))
        XCTAssertTrue(rules.hasField)
    }

    func testASwitchOfTheModeShowsItOnlyInAField() {
        var rules = ModeBubbleRules()
        XCTAssertFalse(rules.modeChanged(at: 1))
        _ = rules.activated(field: 1, app: "a", at: 10)
        XCTAssertTrue(rules.modeChanged(at: 10.1))
        XCTAssertTrue(rules.modeChanged(at: 10.2), "every switch, however soon")
        _ = rules.deactivated(field: 1, at: 11)
        XCTAssertFalse(rules.modeChanged(at: 11.1))
    }

    func testNeverInASecureFieldWhileComposingOrDuringVoice() {
        XCTAssertTrue(ModeBubbleRules.allowed(secure: false, composing: false, voice: false))
        XCTAssertFalse(ModeBubbleRules.allowed(secure: true, composing: false, voice: false))
        XCTAssertFalse(ModeBubbleRules.allowed(secure: false, composing: true, voice: false))
        XCTAssertFalse(ModeBubbleRules.allowed(secure: false, composing: false, voice: true))
    }

    func testARectangleThatIsNotACursorShowsNothing() {
        let screens = [CGRect(x: 0, y: 0, width: 1440, height: 900), CGRect(x: -1920, y: 0, width: 1920, height: 1080)]
        func usable(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> Bool {
            ModeBubbleRules.usable(line: CGRect(x: x, y: y, width: width, height: height), screens: screens)
        }
        XCTAssertTrue(usable(100, 200, 0, 18))
        XCTAssertTrue(usable(-1000, 500, 1, 16), "a second screen")
        XCTAssertTrue(usable(0, 300, 0, 18), "the left edge")
        XCTAssertFalse(usable(0, 0, 0, 0))
        XCTAssertFalse(usable(0, 0, 0, 18))
        XCTAssertFalse(usable(100, 200, 0, 0))
        XCTAssertFalse(usable(5000, 200, 0, 18))
        XCTAssertFalse(usable(100, 200, 0, 900))
        XCTAssertFalse(usable(.nan, 200, 0, 18))
    }
}
