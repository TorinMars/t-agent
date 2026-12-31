import XCTest
@testable import TInputKit

final class UpdateRulesTests: XCTestCase {
    private let id = "com.torinmars.inputmethod.TInput"

    func testOnlyAnotherBuildOfThisInputMethodIsNewer() {
        func newer(_ running: String?, _ disk: [String: Any]?) -> Bool { UpdateRules.newerOnDisk(running: running, disk: disk, bundleIdentifier: id) }
        XCTAssertTrue(newer("a", ["CFBundleIdentifier": id, "TAgentSourceHash": "b"]))
        XCTAssertTrue(newer(nil, ["CFBundleIdentifier": id, "TAgentSourceHash": "b"]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": id, "TAgentSourceHash": "a"]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": id]))
        XCTAssertFalse(newer(nil, ["CFBundleIdentifier": id, "TAgentSourceHash": ""]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": "other", "TAgentSourceHash": "b"]))
        XCTAssertFalse(newer("a", nil))
    }

    func testTheProcessEndsOnlyWhenNothingWouldBeLost() {
        func may(newer: Bool = true, active: Bool = false, composing: Bool = false, voice: Bool = false, dialog: Bool = false, busy: Bool = false) -> Bool {
            UpdateRules.mayExit(newer: newer, active: active, composing: composing, voice: voice, dialog: dialog, busy: busy)
        }
        XCTAssertTrue(may())
        XCTAssertFalse(may(newer: false))
        XCTAssertFalse(may(active: true))
        XCTAssertFalse(may(composing: true))
        XCTAssertFalse(may(voice: true))
        XCTAssertFalse(may(dialog: true))
        XCTAssertFalse(may(busy: true))
    }
}
