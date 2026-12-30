import XCTest
@testable import TInputKit

final class AgentLinkTests: XCTestCase {
    func testOwnItemShowsUntilTheAppAnswers() {
        var merge = MergeState()
        XCTAssertFalse(merge.ownItemVisible)
        merge.inUse = true
        XCTAssertTrue(merge.ownItemVisible)
        XCTAssertTrue(merge.shown(by: 10))
        XCTAssertFalse(merge.ownItemVisible)
        XCTAssertFalse(merge.shown(by: 10), "the same app is watched once")
    }

    func testOwnItemComesBackWhenTheAppEnds() {
        var merge = MergeState()
        merge.inUse = true
        _ = merge.shown(by: 10)
        merge.exited(10)
        XCTAssertTrue(merge.ownItemVisible)
        merge.inUse = false
        XCTAssertFalse(merge.ownItemVisible)
    }

    func testTheLateEndOfAnEarlierAppChangesNothing() {
        var merge = MergeState()
        merge.inUse = true
        _ = merge.shown(by: 10)
        XCTAssertTrue(merge.shown(by: 11))
        merge.exited(10)
        XCTAssertFalse(merge.ownItemVisible)
        XCTAssertEqual(merge.appPid, 11)
    }

    func testOnlyKnownCommands() {
        XCTAssertEqual(AgentCommand(rawValue: "words.clear"), .clearWords)
        XCTAssertNil(AgentCommand(rawValue: "words.everything"))
        XCTAssertNil(AgentCommand(rawValue: ""))
    }

    func testTheStateCrossesAsItIs() throws {
        let state = AgentState(pid: 7, inUse: true, label: "A", mode: "English",
                               menu: [MenuNode("Words", children: [MenuNode("Sync now", .syncNow, enabled: false)])])
        let read = try JSONDecoder().decode(AgentState.self, from: Data(state.json().utf8))
        XCTAssertEqual(read, state)
        XCTAssertEqual(read.menu[0].children?[0].command, "words.syncNow")
    }
}
