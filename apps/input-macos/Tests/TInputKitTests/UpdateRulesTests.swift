import XCTest
@testable import TInputKit

final class UpdateRulesTests: XCTestCase {
    private let id = "com.torinmars.inputmethod.TInput"

    func testOnlyAnotherBuildOfThisInputMethodIsNewer() {
        func newer(_ running: String?, _ disk: [String: Any]?) -> Bool { UpdateRules.waiting(running: running, disk: disk, bundleIdentifier: id) != nil }
        XCTAssertTrue(newer("a", ["CFBundleIdentifier": id, "TAgentInputSourceHash": "b"]))
        XCTAssertTrue(newer(nil, ["CFBundleIdentifier": id, "TAgentInputSourceHash": "b"]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": id, "TAgentInputSourceHash": "a"]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": id]))
        XCTAssertFalse(newer(nil, ["CFBundleIdentifier": id, "TAgentInputSourceHash": ""]))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": "other", "TAgentInputSourceHash": "b"]))
        XCTAssertFalse(newer("a", nil))
        XCTAssertFalse(newer("a", ["CFBundleIdentifier": id, "TAgentSourceHash": "b"]))
    }
}
